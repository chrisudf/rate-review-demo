"""Say which lenders moved their variable rates in a build, as a message to send.

    python -m rates.notify NEW.json --previous OLD.json           # the message, in Markdown
    python -m rates.notify NEW.json --previous OLD.json --title   # its one-line title
    python -m rates.notify NEW.json --previous OLD.json --shared CHECK.json

`--shared` takes the output of `node tools/shared-to-check.mjs`: the entries of the shared
reference rate tables made before a move. The message then lists the ones these lenders have.

Prints nothing when the build recorded no move that the build before did not already have,
so running twice on a day says nothing the second time. The weekly workflow opens a GitHub
issue with the message: whoever watches the repository's issues is told by GitHub.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .moves import KINDS

LABELS = {"OO_PI": "Owner occ. P&I", "OO_IO": "Owner occ. IO", "INV_PI": "Investment P&I", "INV_IO": "Investment IO"}


def _entries(data: dict | None) -> list[tuple[str, dict]]:
    moves = data.get("moves") if isinstance(data, dict) else None
    out = []
    for brand, entries in moves.items() if isinstance(moves, dict) else []:
        for entry in entries if isinstance(entries, list) else []:
            if isinstance(entry, dict) and isinstance(entry.get("on"), str):
                out.append((brand, entry))
    return out


def new_moves(new: dict, previous: dict | None) -> list[tuple[str, dict]]:
    """The moves `new` records that `previous` does not, as (brand, entry), by lender name."""
    seen = _entries(previous)
    found = [item for item in _entries(new) if item not in seen]
    return sorted(found, key=lambda item: (item[0].lower(), item[1]["on"]))


def _name(brand: str) -> str:
    """A lender's name, safe in an issue: it comes from the banks' data, not from us."""
    text = " ".join(str(brand).split())
    for char, plain in (("@", "(at)"), ("|", "/"), ("<", "("), (">", ")"), ("`", "'"), ("[", "("), ("]", ")")):
        text = text.replace(char, plain)
    return text


def _change(value) -> str:
    if not isinstance(value, (int, float)) or value == 0:
        return "—"
    return f"{'+' if value > 0 else '−'}{abs(value):.2f}"


def title(found: list[tuple[str, dict]]) -> str:
    names = sorted({_name(brand) for brand, _ in found}, key=str.lower)
    day = max(entry["on"] for _, entry in found)
    who = ", ".join(names) if len(names) <= 3 else f"{len(names)} lenders"
    return f"Variable rates moved: {who} (refresh of {day})"


def _rate(value) -> str:
    return f"{value:.2f}%" if isinstance(value, (int, float)) else "—"


def _who(entry: dict) -> str:
    """The lender of a shared entry, with the product when the entry is one product's."""
    product = entry.get("product")
    return f"{_name(entry['brand'])} ({_name(product)})" if isinstance(product, str) and product.strip() else _name(entry["brand"])


def shared_lines(found: list[tuple[str, dict]], shared: list | None) -> list[str]:
    """The part of the message about the shared reference rate tables; nothing when `shared` is None.

    `shared` is the list tools/shared-to-check.mjs prints. Entries of the lenders in `found`
    are set out one kind of loan a line; lenders marked for an earlier move are only named.
    """
    if shared is None:
        return []
    entries = [e for e in shared if isinstance(e, dict) and isinstance(e.get("brand"), str) and isinstance(e.get("kinds"), list)]
    moved = {brand for brand, _ in found}
    rows = []
    for entry in entries:
        if entry["brand"] not in moved:
            continue
        for kind in entry["kinds"]:
            if not isinstance(kind, dict) or kind.get("kind") not in LABELS:
                continue
            rate, change = kind.get("rate"), kind.get("change")
            both = isinstance(rate, (int, float)) and isinstance(change, (int, float))
            since = f"{_change(change)} by {kind.get('on')}" if change else f"moved, last by {kind.get('on')}"
            rows.append(
                f"| {_who(entry)} | {LABELS[kind['kind']]} | {_rate(rate)} | {entry.get('updated') or '—'} "
                f"| {since} | {_rate(rate + change) if both else '—'} |"
            )
    lines = ["", "### Shared reference rates to check", ""]
    if rows:
        lines += [
            "These entries of the shared table were made before the move. "
            "The last column is the rate entered plus the change in the lender's variable rates since: where to expect it, not a figure that was looked up.",
            "",
            "| Lender | Loan | Rate entered | Entered | Variable rates since | If it moved with them |",
            "|---|---|--:|---|---|--:|",
            *rows,
        ]
    else:
        lines.append("None of these lenders has an entry in the shared reference rate tables that was made before the move.")
    earlier = sorted({_name(e["brand"]) for e in entries if e["brand"] not in moved}, key=str.lower)
    if earlier:
        lines += ["", f"Still marked from earlier moves: {', '.join(earlier)}."]
    return lines


ISSUE_FOOTER = "Opened by the weekly refresh. Close it once the shared reference rates have been checked."


def message(
    found: list[tuple[str, dict]],
    held: dict | None = None,
    site: str | None = None,
    shared: list | None = None,
    footer: str = ISSUE_FOOTER,
) -> str:
    # One line a paragraph: GitHub keeps the line breaks of an issue as they are written.
    lines = [
        "These lenders changed most of their variable rates by the same amount between two weekly refreshes. "
        "That is what a change of reference rate looks like in the data: "
        "a reason to look the reference rate up again, not the new rate itself.",
        "",
        "| Lender | " + " | ".join(LABELS[kind] for kind in KINDS) + " | Between refreshes |",
        "|---|" + "--:|" * len(KINDS) + "---|",
    ]
    for brand, entry in found:
        since = entry.get("since")
        between = f"{since} to {entry['on']}" if isinstance(since, str) and since != entry["on"] else f"by {entry['on']}"
        lines.append(f"| {_name(brand)} | " + " | ".join(_change(entry.get(kind)) for kind in KINDS) + f" | {between} |")
    lines += [
        "",
        "Changes are in percentage points. "
        'A reference rate entered before the move, in a browser or in the shared file, is now marked "check" on the page'
        + (f": {site}" if site else "."),
    ]
    lines += shared_lines(found, shared)
    if held:
        names = ", ".join(sorted((_name(brand) for brand in held), key=str.lower))
        lines += ["", f"Not fetched in full this week, so not fully compared: {names}. Their last rates are held and compared when they are back."]
    lines += ["", footer]
    return "\n".join(lines) + "\n"


def _read(path: Path | None, kind: type = dict):
    try:
        data = json.loads(path.read_text(encoding="utf-8")) if path else None
    except (OSError, ValueError):
        return None
    return data if isinstance(data, kind) else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("new", type=Path)
    parser.add_argument("--previous", type=Path, help="the build before; without it every recorded move counts as new")
    parser.add_argument("--title", action="store_true", help="print the one-line title instead of the message")
    parser.add_argument("--site", help="address of the page, for the message")
    parser.add_argument("--shared", type=Path, help="output of tools/shared-to-check.mjs; a file that cannot be read is left out")
    args = parser.parse_args(argv)

    new = _read(args.new)
    if new is None:
        print(f"{args.new} could not be read", file=sys.stderr)
        return 1
    found = new_moves(new, _read(args.previous))
    if found:
        held = new.get("held") if isinstance(new.get("held"), dict) else None
        sys.stdout.write(title(found) + "\n" if args.title else message(found, held, args.site, _read(args.shared, list)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
