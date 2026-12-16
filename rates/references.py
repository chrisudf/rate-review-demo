"""Read the lenders' reference rates again from their own web pages.

Reference rates are not in the CDR data, so the shared table
(site/data/reference-rates.csv) is filled in from each lender's reference rate page. This
module reads those pages again and writes the figures that have changed into the table,
for the lenders whose page can be read by a program: the figures are in the page as it
is sent (not filled in by a script), on a path the site's robots.txt leaves open.

It is careful rather than clever. A figure is taken only from the cell that follows a
label this module knows ("Rocket Variable Rate"), and a line of the table is changed only
when every figure on it was found and looks like a reference rate. A page that cannot be
fetched, a label that has gone, a figure outside 1% to 20% or more than a point away from
the one in the table: the line stays as it was and the report says why, for someone to
look.

A line's `updated` date is the day its figures were last taken from the lender's page. It
moves when a figure changed. It also moves when the line was read unchanged and its date
is four weeks old, so that a line read at every refresh never turns "60 days old: check"; but
not within two weeks of a move of the lender's variable rates in the record of moves, when
an unchanged page more likely means the lender has not updated it yet. A line the record
flags "to check" so keeps the flag until the page shows the move or has had time to.

    python -m rates.references site/data/reference-rates.csv
"""

from __future__ import annotations

import argparse
import csv
import html
import http.client
import io
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from rates.cdr import TIMEOUT, USER_AGENT

KINDS = ("OO_PI", "OO_IO", "INV_PI", "INV_IO")
KIND_NAMES = {
    "OO_PI": "owner occ. P&I",
    "OO_IO": "owner occ. IO",
    "INV_PI": "investment P&I",
    "INV_IO": "investment IO",
}
# The name robots.txt files are asked about: the first word of the User-Agent header.
ROBOT_NAME = USER_AGENT.split("/")[0]
MAX_BYTES = 5_000_000
# A reference rate outside this range, or this far from the figure in the table, is taken
# as a misreading and not written.
LOWEST, HIGHEST = 1.0, 20.0
MAX_STEP = 1.0
# A line read unchanged gets today's date once its own is this old (well inside the 60
# days after which the page flags an entry), unless the lender moved its variable rates
# less than SETTLE ago: its page may not show the move yet.
CONFIRM_AFTER = timedelta(days=28)
SETTLE = timedelta(days=14)

_PERCENT = re.compile(r"^(\d{1,2}(?:\.\d{1,2})?)\s*%(?:\s*p\.?\s*a\.?)?$", re.IGNORECASE)
_SIGNED = re.compile(r"^[+\-−–]\s*\d{1,2}(?:\.\d{1,2})?\s*%(?:\s*p\.?\s*a\.?)?$", re.IGNORECASE)
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


class Unreadable(Exception):
    """Why a figure, or a whole page, could not be read."""


@dataclass(frozen=True)
class Cell:
    """Where one figure is on a page: the `nth` percentage in the cells after `label`.

    `section` is the part of the page the label is looked for in (a page may use the same
    label under "Owner Occupier" and under "Investment"). `effective_nth` is for a page
    that shows the current figure beside one "effective from" a date: that column is read
    instead once the date has come.
    """

    label: str
    nth: int = 1
    section: str | None = None
    effective_nth: int | None = None


@dataclass(frozen=True)
class Source:
    """One lender's page: its address and the cells of each line of the table.

    `rows` goes from the product ("" for the lender's standard reference rates) to the
    cell of each kind of loan. `sections` names the parts of the page by the run of cells
    each starts with. `effective` is the pattern of the column header that carries the
    date (see Cell.effective_nth); its one group is the date.
    """

    lender: str
    url: str
    rows: dict[str, dict[str, Cell]]
    sections: dict[str, tuple[str, ...]] = field(default_factory=dict)
    effective: str | None = None


def _four(oo_pi: str, oo_io: str, inv_pi: str, inv_io: str) -> dict[str, Cell]:
    return dict(zip(KINDS, (Cell(oo_pi), Cell(oo_io), Cell(inv_pi), Cell(inv_io))))


def _commbank(label: str) -> dict[str, Cell]:
    return {
        "OO_PI": Cell(label, 1, "Owner Occupier", 2),
        "OO_IO": Cell(label, 3, "Owner Occupier", 4),
        "INV_PI": Cell(label, 1, "Investment", 2),
        "INV_IO": Cell(label, 3, "Investment", 4),
    }


def _st_george(lender: str, host: str) -> Source:
    return Source(
        lender,
        f"https://{host}/personal/home-loans/home-loan-interest-rates/table",
        {
            "": _four(
                "Owner Occupier Standard Variable Rate",
                "Owner Occupier Interest Only Standard Variable Rate",
                "Residential Investment Standard Variable Rate",
                "Residential Investment Interest Only Standard Variable Rate",
            ),
            "Basic": _four(
                "Owner Occupier Basic Rate",
                "Owner Occupier Interest Only Basic Rate",
                "Residential Investment Basic Rate",
                "Residential Investment Interest Only Basic Rate",
            ),
        },
    )


# The lender names and products are those of site/data/reference-rates.csv. The labels
# are the lenders' own words, as on their pages on 15 December 2026.
SOURCES = [
    Source(
        "ANZ",
        "https://www.anz.com.au/personal/home-loans/interest-rates/rate-changes/",
        {
            "": _four(
                "ANZ Standard Variable Home Loan Index Rate",
                "ANZ Standard Variable Home Loan Interest Only Index Rate",
                "ANZ Standard Variable Residential Investment Property Loan Index Rate",
                "ANZ Standard Variable Residential Investment Property Loan (RIPL) Interest Only Index Rate",
            ),
            "Simplicity PLUS": _four(
                "ANZ Simplicity PLUS Home Loan Index Rate",
                "ANZ Simplicity PLUS Home Loan Interest Only Index Rate",
                "ANZ Simplicity PLUS Residential Investment Property Loan (RIPL) Index Rate",
                "ANZ Simplicity PLUS Residential Investment Property Loan (RIPL) Interest Only Index Rate",
            ),
        },
    ),
    Source(
        "CommBank",
        "https://www.commbank.com.au/news/rate-announcement.html",
        {
            "": _commbank("Standard Variable Rate"),
            "Economiser": _commbank("Economiser (Off sale)"),
            "Extra": _commbank("Extra Home Loan (Off sale)"),
            "No Fee": _commbank("No Fee (Off sale)"),
        },
        sections={
            "Owner Occupier": ("Owner Occupier", "Product name"),
            "Investment": ("Investment", "Product name"),
        },
        effective=r"^Reference Rate effective from (\d{1,2} [A-Za-z]{3,9} \d{4})",
    ),
    Source(
        "Westpac",
        "https://www.westpac.com.au/home-loans/manage-home-loan/reference-rates",
        {
            "": _four(
                "Rocket Variable Rate",
                "Rocket Interest Only Rate",
                "Rocket Investment Rate",
                "Rocket Interest Only Invest Rate",
            ),
            "Flexi First": _four(
                "Flexi First Rate",
                "Flexi First Interest Only Rate",
                "Flexi First Investment Rate",
                "Flexi First Interest Only Invest Rate",
            ),
        },
    ),
    _st_george("St.George Bank", "www.stgeorge.com.au"),
    _st_george("Bank of Melbourne", "www.bankofmelbourne.com.au"),
    _st_george("BankSA", "www.banksa.com.au"),
    Source(
        "Bendigo Bank",
        "https://www.bendigobank.com.au/personal/home-loans/rates/",
        {
            "": _four(
                "Residential Variable Rate",
                "Residential Variable Interest Only Rate",
                "Bendigo Investment Rate",
                "Bendigo Investment Interest Only Rate",
            ),
        },
    ),
]

# Lenders in the table whose page this module does not read, and why. Their lines are
# kept up by hand; the page's "to check" flag says when.
BY_HAND = {
    "AMP - My AMP": "the page fills in its figures with a script",
    "ING BANK (Australia) Ltd": "the page fills in its figures with a script",
    "Macquarie Bank Limited": "the rates are a PDF on a path the site's robots.txt closes to programs",
    "NATIONAL AUSTRALIA BANK": "the rates are a PDF and the site refuses this program",
}


# ---- reading a page ----------------------------------------------------------------


def _clean(text: str) -> str:
    return re.sub(r"[\s\xa0]+", " ", text).strip()


def _key(text: str) -> str:
    return _clean(text).casefold()


def page_cells(page: str) -> list[str]:
    """The pieces of text of an HTML page, in order: whatever sits between two tags."""
    page = re.sub(r"(?is)<(script|style|noscript)\b.*?</\1\s*>", " ", page)
    page = re.sub(r"(?s)<!--.*?-->", " ", page)
    cells = (_clean(html.unescape(piece)) for piece in re.split(r"(?s)<[^>]*>", page))
    return [cell for cell in cells if cell]


def _find(cells: list[str], run: tuple[str, ...], start: int = 0, stop: int | None = None) -> list[int]:
    """Where the run of cells starts, each time it occurs between start and stop."""
    keys = [_key(cell) for cell in run]
    stop = len(cells) if stop is None else stop
    return [i for i in range(start, stop - len(keys) + 1) if [_key(cell) for cell in cells[i : i + len(keys)]] == keys]


def _sections(cells: list[str], source: Source) -> dict[str | None, tuple[int, int]]:
    """The cells each section covers: from its opening run to the next section's."""
    starts = {}
    for name, run in source.sections.items():
        found = _find(cells, run)
        if len(found) != 1:
            raise Unreadable(f'the "{name}" part of the page was found {len(found)} times, not once')
        starts[name] = found[0]
    spans: dict[str | None, tuple[int, int]] = {None: (0, len(cells))}
    for name, start in starts.items():
        later = [other for other in starts.values() if other > start]
        spans[name] = (start, min(later) if later else len(cells))
    return spans


def _date(text: str) -> date | None:
    """A date written "13 Nov 2026" or "13 November 2026"."""
    found = re.fullmatch(r"(\d{1,2}) ([A-Za-z]{3})[A-Za-z]* (\d{4})", text.strip())
    if not found or found.group(2).lower() not in _MONTHS:
        return None
    try:
        return date(int(found.group(3)), _MONTHS.index(found.group(2).lower()) + 1, int(found.group(1)))
    except ValueError:
        return None


def _effective(cells: list[str], span: tuple[int, int], pattern: str) -> date:
    """The one date the "effective from" column headers of this part of the page carry."""
    dates = set()
    for cell in cells[span[0] : span[1]]:
        found = re.search(pattern, cell)
        if found:
            dates.add(_date(found.group(1)))
    if len(dates) != 1 or None in dates:
        raise Unreadable('the date of the "effective from" column could not be read')
    return dates.pop()


def _figures_after(cells: list[str], at: int) -> list[float]:
    """The percentages in the cells right after the label: the row's figures.

    A signed one ("+0.25% p.a.", the change) is passed over; anything else ends the row.
    """
    figures = []
    for cell in cells[at + 1 :]:
        found = _PERCENT.match(cell)
        if found:
            figures.append(float(found.group(1)))
        elif not _SIGNED.match(cell):
            break
    return figures


def read_page(source: Source, page: str, today: date) -> dict[tuple[str, str], float | Unreadable]:
    """Each figure of the source, by (product, kind): the rate, or why it could not be read."""
    cells = page_cells(page)
    spans = _sections(cells, source)
    out: dict[tuple[str, str], float | Unreadable] = {}
    for product, kinds in source.rows.items():
        for kind, cell in kinds.items():
            try:
                out[product, kind] = _read_cell(cells, spans, source, cell, today)
            except Unreadable as why:
                out[product, kind] = why
    return out


def _read_cell(cells: list[str], spans: dict, source: Source, cell: Cell, today: date) -> float:
    span = spans[cell.section]
    where = f' under "{cell.section}"' if cell.section else ""
    found = _find(cells, (cell.label,), *span)
    if not found:
        raise Unreadable(f'"{cell.label}" is not on the page{where}')
    nth = cell.nth
    if cell.effective_nth is not None:
        if not source.effective:
            raise Unreadable(f'"{cell.label}" has an "effective from" column but the page has no pattern for it')
        if _effective(cells, span, source.effective) <= today:
            nth = cell.effective_nth
    figures = set()
    for at in found:
        row = _figures_after(cells, at)
        if len(row) < nth:
            raise Unreadable(f'"{cell.label}"{where} is followed by {len(row)} figures, not the {nth} expected')
        figures.add(row[nth - 1])
    if len(figures) != 1:
        raise Unreadable(f'"{cell.label}" is on the page{where} {len(found)} times with different figures')
    return figures.pop()


# ---- fetching ----------------------------------------------------------------------


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html, text/plain;q=0.9, */*;q=0.1"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return resp.read(MAX_BYTES + 1)


def robots_allow(robots: str, path: str, name: str = ROBOT_NAME) -> bool:
    """Whether a robots.txt lets the program called `name` fetch the path.

    The rules of the group that names the program, or else of the "*" group; the longest
    matching rule decides, Allow winning a tie. Blank lines do not end a group.
    """
    groups: list[tuple[list[str], list[tuple[str, str]]]] = []
    agents: list[str] = []
    rules: list[tuple[str, str]] = []
    for line in robots.splitlines():
        key, colon, value = line.split("#", 1)[0].partition(":")
        key, value = key.strip().lower(), value.strip()
        if not colon:
            continue
        if key == "user-agent":
            if rules or not agents:
                agents, rules = [], []
                groups.append((agents, rules))
            agents.append(value.lower())
        elif key in ("allow", "disallow") and agents:
            rules.append((key, value))
    mine = [rule for group, group_rules in groups if name.lower() in group for rule in group_rules]
    if not any(name.lower() in group for group, _ in groups):
        mine = [rule for group, group_rules in groups if "*" in group for rule in group_rules]
    best = (-1, True)
    for kind, pattern in mine:
        if not pattern:
            continue
        regex = "".join(".*" if ch == "*" else re.escape(ch) for ch in pattern.rstrip("$"))
        if re.match(regex + ("$" if pattern.endswith("$") else ""), path):
            best = max(best, (len(pattern), kind == "allow"))
    return best[1]


def fetch(url: str, get=_get) -> str:
    """The page as text, when the site's robots.txt allows it; Unreadable otherwise."""
    parts = urllib.parse.urlsplit(url)
    try:
        robots = get(f"{parts.scheme}://{parts.netloc}/robots.txt").decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        e.close()
        if e.code not in (404, 410):
            raise Unreadable(f"the site would not give its robots.txt (HTTP {e.code})") from e
        robots = ""
    except (OSError, http.client.HTTPException) as e:
        raise Unreadable(f"the site's robots.txt could not be fetched ({e})") from e
    if not robots_allow(robots, parts.path or "/"):
        raise Unreadable("the site's robots.txt closes this page to programs")
    try:
        body = get(url)
    except urllib.error.HTTPError as e:
        e.close()
        raise Unreadable(f"the site refused (HTTP {e.code})") from e
    except (OSError, http.client.HTTPException) as e:
        raise Unreadable(f"the page could not be fetched ({e})") from e
    if len(body) > MAX_BYTES:
        raise Unreadable("the page is larger than expected")
    return body.decode("utf-8", errors="replace")


# ---- the table ---------------------------------------------------------------------


@dataclass
class Outcome:
    """What happened to one line of the table.

    status is "changed" (new figures written), "confirmed" (read unchanged, and the date
    moved to today), "same" (read, nothing to write), "failed" (should have been read but
    was not: `why` says) or "by hand" (not a line this module reads). `moves` lists
    (kind, old, new) for a changed line.
    """

    lender: str
    product: str
    status: str
    why: str = ""
    moves: list[tuple[str, float, float]] = field(default_factory=list)

    @property
    def who(self) -> str:
        return f"{self.lender} ({self.product})" if self.product else self.lender


def _number(text: str) -> float | None:
    try:
        return float(text.strip().rstrip("%"))
    except ValueError:
        return None


def _written(rate: float) -> str:
    return f"{rate:.2f}".rstrip("0").rstrip(".")


def _day(text) -> date | None:
    try:
        return date.fromisoformat(str(text).strip()[:10])
    except ValueError:
        return None


def _settled(moves: dict | None, lender: str, updated: date | None, today: date) -> bool:
    """Whether an unchanged page can be believed: no recent move it may not show yet."""
    record = moves.get(lender) if isinstance(moves, dict) else None
    for move in record if isinstance(record, list) else []:
        on = _day(move.get("on")) if isinstance(move, dict) else None
        if on and (updated is None or on >= updated) and today - on < SETTLE:
            return False
    return True


def refresh(text: str, today: date, load=None, moves: dict | None = None) -> tuple[str, list[Outcome]]:
    """The table with the figures read again, and what happened to each of its lines.

    `text` is the CSV; the text returned is the same file with the changed figures and
    the lines' new `updated` dates. `load(url)` returns a page or raises Unreadable
    (fetch, unless a test passes its own). `moves` is the record of lenders moving their
    variable rates, from rates.json.
    """
    load = load or fetch
    records = list(csv.reader(io.StringIO(text)))
    if not records:
        raise ValueError("the reference rates file is empty")
    header = [name.strip() for name in records[0]]
    missing = [name for name in ("lender", "updated", *KINDS) if name not in header]
    if missing:
        raise ValueError(f"the reference rates file has no {', '.join(missing)} column")
    col = {name: header.index(name) for name in header}
    sources = {source.lender: source for source in SOURCES}
    pages: dict[str, dict | Unreadable] = {}
    outcomes = []
    for record in records[1:]:
        if len(record) < len(header) or not record[col["lender"]].strip():
            continue
        lender = record[col["lender"]].strip()
        product = record[col["product"]].strip() if "product" in col else ""
        source = sources.get(lender)
        if source is None or product not in source.rows:
            why = BY_HAND.get(lender, "no page this program knows") if source is None else "not a product this program knows on the lender's page"
            outcomes.append(Outcome(lender, product, "by hand", why))
            continue
        if lender not in pages:
            try:
                pages[lender] = read_page(source, load(source.url), today)
            except Unreadable as why:
                pages[lender] = why
        page = pages[lender]
        if isinstance(page, Unreadable):
            outcomes.append(Outcome(lender, product, "failed", str(page)))
            continue
        outcome = Outcome(lender, product, "same")
        for kind in KINDS:
            old = _number(record[col[kind]])
            if old is None:
                continue  # a kind the table leaves blank stays blank
            new = page.get((product, kind), Unreadable(f"no cell is known for {KIND_NAMES[kind]}"))
            if isinstance(new, Unreadable):
                outcome.status, outcome.why = "failed", str(new)
            elif not LOWEST <= new <= HIGHEST:
                outcome.status, outcome.why = "failed", f"{KIND_NAMES[kind]} read as {_written(new)}%, which is not a reference rate"
            elif abs(new - old) > MAX_STEP + 1e-9:
                outcome.status = "failed"
                outcome.why = f"{KIND_NAMES[kind]} read as {_written(new)}%, more than {_written(MAX_STEP)} from the {_written(old)}% in the table"
            elif abs(new - old) > 1e-9:
                outcome.moves.append((kind, old, new))
            if outcome.status == "failed":
                break
        updated = _day(record[col["updated"]])
        if outcome.status == "failed":
            outcome.moves = []
        elif outcome.moves:
            outcome.status = "changed"
            for kind, _, new in outcome.moves:
                record[col[kind]] = _written(new)
            record[col["updated"]] = today.isoformat()
        elif (updated is None or today - updated >= CONFIRM_AFTER) and _settled(moves, lender, updated, today):
            outcome.status = "confirmed"
            record[col["updated"]] = today.isoformat()
        outcomes.append(outcome)
    if not any(outcome.status in ("changed", "confirmed") for outcome in outcomes):
        return text, outcomes
    out = io.StringIO()
    csv.writer(out, lineterminator="\n").writerows(records)
    return out.getvalue(), outcomes


def report(outcomes: list[Outcome], today: date) -> str:
    """What the reading found, in Markdown: for the run's summary and the issue."""
    by = {status: [o for o in outcomes if o.status == status] for status in ("changed", "confirmed", "failed", "same", "by hand")}
    lines = [f"### Reference rates read again from the lenders' pages ({today.isoformat()})", ""]
    if by["changed"]:
        lines.append("Changed in `site/data/reference-rates.csv`:")
        for o in by["changed"]:
            moves = ", ".join(f"{KIND_NAMES[kind]} {_written(old)}% → {_written(new)}%" for kind, old, new in o.moves)
            lines.append(f"- {o.who}: {moves}")
        lines.append("")
    if by["failed"]:
        lines.append("Could not be read, left as they were. Look at the lender's page:")
        for o in by["failed"]:
            lines.append(f"- {o.who}: {o.why}")
        lines.append("")
    if by["confirmed"]:
        lines.append(f"Read, no change, and dated today: {', '.join(o.who for o in by['confirmed'])}.")
        lines.append("")
    if by["same"]:
        lines.append(f"Read, no change: {', '.join(o.who for o in by['same'])}.")
        lines.append("")
    if by["by hand"]:
        lines.append("Not read by this program, kept up by hand:")
        reasons: dict[str, list[str]] = {}
        for o in by["by hand"]:
            reasons.setdefault(o.why, []).append(o.who)
        for why, who in reasons.items():
            lines.append(f"- {', '.join(who)}: {why}")
        lines.append("")
    if not outcomes:
        lines.append("The table has no lines.")
        lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read the lenders' reference rates again from their pages.")
    parser.add_argument("table", type=Path, help="site/data/reference-rates.csv")
    parser.add_argument("--rates", type=Path, help="site/data/rates.json, for its record of lenders' moves")
    parser.add_argument("--report", type=Path, help="write the Markdown report here as well as printing it")
    parser.add_argument("--dry-run", action="store_true", help="read and report, but leave the file alone")
    parser.add_argument("--today", type=date.fromisoformat, help="the date to write (default: today, UTC)")
    args = parser.parse_args(argv)

    today = args.today or datetime.now(timezone.utc).date()
    text = args.table.read_text(encoding="utf-8")
    moves = None
    if args.rates:
        try:
            moves = json.loads(args.rates.read_text(encoding="utf-8")).get("moves")
        except (OSError, ValueError, AttributeError) as e:
            print(f"{args.rates}: not read ({e}); going on without the record of moves", file=sys.stderr)
    try:
        new, outcomes = refresh(text, today, moves=moves)
    except ValueError as e:
        print(f"{args.table}: {e}", file=sys.stderr)
        return 1
    if new != text and not args.dry_run:
        args.table.write_text(new, encoding="utf-8")
    found = report(outcomes, today)
    if args.report:
        args.report.write_text(found, encoding="utf-8")
    print(found)
    return 0


if __name__ == "__main__":
    sys.exit(main())
