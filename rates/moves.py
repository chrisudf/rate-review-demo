"""Spot a lender moving its variable rates together between one build and the next.

A lender's reference rate is not in the CDR data. When it moves, though, every variable rate
priced off it moves by the same amount, so the same shift across a lender's variable rates
is the sign that its reference rate moved too. A repricing of one product, or of the
discount for new customers, changes some rates and leaves the rest alone: that is not
recorded. The record is a hint to go and check the reference rate, never the rate itself.

A lender that cannot be reached has no rates in that build, so there would be nothing to
compare when it comes back. Its variable rates from the last build that had them are held
in rates.json until then (see hold_rates), and the comparison is made against those.
"""

from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

KINDS = ("OO_PI", "OO_IO", "INV_PI", "INV_IO")
# Fewer rows than this of one kind of loan say too little on their own.
MIN_ROWS = 3
# More than this share of the rows must have moved by the same amount.
MIN_SHARE = 0.5
# How long a move stays in rates.json.
KEEP_DAYS = 730
# How long the rates of a lender that cannot be reached are held for comparison.
HOLD_DAYS = 180
# What a held rate keeps: enough to match it again, and the rate.
HELD_FIELDS = ("productId", "purpose", "repayment", "lvrMin", "lvrMax", "balMin", "balMax", "rate")


def _key(row: dict) -> tuple:
    return (
        row.get("brand"),
        row.get("productId"),
        row.get("purpose"),
        row.get("repayment"),
        row.get("lvrMin"),
        row.get("lvrMax"),
        row.get("balMin"),
        row.get("balMax"),
    )


def _variable(rows: list[dict]) -> dict[tuple, list[float]]:
    out: dict[tuple, list[float]] = {}
    for row in rows:
        if row.get("type") == "VARIABLE" and isinstance(row.get("rate"), (int, float)):
            out.setdefault(_key(row), []).append(row["rate"])
    return out


def _changes(old_rows: list[dict], new_rows: list[dict]) -> dict[str, dict[str, list[float]]]:
    """{brand: {kind: [change of each rate found in both builds]}}, in percentage points."""
    old, new = _variable(old_rows), _variable(new_rows)
    out: dict[str, dict[str, list[float]]] = {}
    for key, rates in new.items():
        before = old.get(key)
        # A product can list several rates for the same borrower; they pair up in order.
        # With a different number of them there is no telling which is which.
        if before is None or len(before) != len(rates):
            continue
        brand, kind = key[0], f"{key[2]}_{key[3]}"
        if kind not in KINDS:
            continue
        found = out.setdefault(brand, {}).setdefault(kind, [])
        found += [round(b - a, 2) for a, b in zip(sorted(before), sorted(rates))]
    return out


def _common(changes: list[float]) -> float | None:
    """The change most of the rates share, when it is a change at all."""
    if len(changes) < MIN_ROWS:
        return None
    change, count = Counter(changes).most_common(1)[0]
    return change if change != 0 and count > len(changes) * MIN_SHARE else None


def rate_moves(old_rows: list[dict], new_rows: list[dict]) -> dict[str, dict[str, float]]:
    """{brand: {kind: change}} for lenders whose variable rates moved together.

    A kind of loan ("OO_PI") is judged on its own rows when it has MIN_ROWS of them. With
    fewer it follows the lender as a whole, and only when each of its own rows moved by the
    amount most of the lender's rates did.
    """
    out: dict[str, dict[str, float]] = {}
    for brand, kinds in _changes(old_rows, new_rows).items():
        whole = _common([change for changes in kinds.values() for change in changes])
        moved = {}
        for kind in KINDS:
            changes = kinds.get(kind, [])
            if len(changes) >= MIN_ROWS:
                change = _common(changes)
            else:
                change = whole if changes and whole is not None and all(c == whole for c in changes) else None
            if change is not None:
                moved[kind] = change
        if moved:
            out[brand] = moved
    return out


def _day(text) -> date | None:
    try:
        return date.fromisoformat(text) if isinstance(text, str) else None
    except ValueError:
        return None


def _with_variable(rows: list[dict]) -> set[str]:
    return {row.get("brand") for row in rows if row.get("type") == "VARIABLE"}


def earlier_rows(previous: dict | None) -> tuple[list[dict], dict[str, str]]:
    """What a build is compared with: (rows, {brand: day}).

    The rows are the build before's, plus the rates it was holding for lenders it had no
    variable rates for. The days are when those held rates were last seen, by lender.
    """
    if not previous:
        return [], {}
    rows = [row for row in previous.get("rows") or [] if isinstance(row, dict)]
    present = _with_variable(rows)
    days: dict[str, str] = {}
    held = previous.get("held")
    for brand, entry in held.items() if isinstance(held, dict) else []:
        if brand in present or not isinstance(entry, dict) or _day(entry.get("on")) is None:
            continue
        kept = [r for r in entry.get("rows") or [] if isinstance(r, dict)]
        if kept:
            rows += [{**r, "brand": brand, "type": "VARIABLE"} for r in kept]
            days[brand] = entry["on"]
    return rows, days


def hold_rates(previous: dict | None, new_rows: list[dict], unreachable, on: str, keep_days: int = HOLD_DAYS) -> dict:
    """The rates to hold in this build: {brand: {"on": day last seen, "rows": [...]}}.

    For each lender in `unreachable` (the fetch failed) with no variable rates in
    `new_rows`: its variable rates from the build before, or the ones that build was
    already holding, with the day they were seen. A lender that is back, one that never had
    rates, and one not seen for more than `keep_days` are not held. A lender with no error
    and no rates has withdrawn them, and is not held either.
    """
    rows, days = earlier_rows(previous)
    fetched = previous.get("fetchedAt") if previous else None
    before = fetched[:10] if isinstance(fetched, str) else None
    today, present = _day(on), _with_variable(new_rows)
    out = {}
    for brand in sorted(set(unreachable) - present):
        seen = days.get(brand, before)
        last = [row for row in rows if row.get("brand") == brand and row.get("type") == "VARIABLE"]
        if not last or _day(seen) is None or today is None or (today - _day(seen)).days > keep_days:
            continue
        out[brand] = {"on": seen, "rows": [{field: row.get(field) for field in HELD_FIELDS} for row in last]}
    return out


def merge_moves(
    history,
    found: dict[str, dict[str, float]],
    on: str,
    since: str | None,
    keep_days: int = KEEP_DAYS,
    since_by: dict[str, str] | None = None,
) -> dict:
    """The record for rates.json: {brand: [{"on", "since", kind: change, ...}, ...]}, oldest first.

    `history` is the record in the build before (anything unreadable in it is dropped),
    `found` what rate_moves saw in this one. `on` is the day of this build and `since` the
    day of the one before: the data is fetched weekly, so a move happened between the two.
    `since_by` gives an earlier day for lenders compared with held rates.
    Moves older than `keep_days` fall off.
    """
    floor = _day(on) - timedelta(days=keep_days) if _day(on) else None
    out: dict[str, list[dict]] = {}
    if isinstance(history, dict):
        for brand, entries in history.items():
            if not isinstance(entries, list):
                continue
            kept = [
                entry
                for entry in entries
                if isinstance(entry, dict)
                and _day(entry.get("on")) is not None
                and (floor is None or _day(entry["on"]) >= floor)
                and any(isinstance(entry.get(kind), (int, float)) for kind in KINDS)
            ]
            if kept:
                out[brand] = kept
    for brand, moved in found.items():
        before = (since_by or {}).get(brand, since)
        entry = {"on": on, **({"since": before} if before else {}), **moved}
        out.setdefault(brand, []).append(entry)
    return {brand: sorted(entries, key=lambda e: e["on"]) for brand, entries in sorted(out.items())}
