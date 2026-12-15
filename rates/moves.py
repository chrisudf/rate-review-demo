"""Spot a lender moving its variable rates together between one build and the next.

A lender's reference rate is not in the CDR data. When it moves, though, every variable rate
priced off it moves by the same amount, so the same shift across a lender's variable rates
is the sign that its reference rate moved too. A repricing of one product, or of the
discount for new customers, changes some rates and leaves the rest alone: that is not
recorded. The record is a hint to go and check the reference rate, never the rate itself.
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


def merge_moves(history, found: dict[str, dict[str, float]], on: str, since: str | None, keep_days: int = KEEP_DAYS) -> dict:
    """The record for rates.json: {brand: [{"on", "since", kind: change, ...}, ...]}, oldest first.

    `history` is the record in the build before (anything unreadable in it is dropped),
    `found` what rate_moves saw in this one. `on` is the day of this build and `since` the
    day of the one before: the data is fetched weekly, so a move happened between the two.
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
        entry = {"on": on, **({"since": since} if since else {}), **moved}
        out.setdefault(brand, []).append(entry)
    return {brand: sorted(entries, key=lambda e: e["on"]) for brand, entries in sorted(out.items())}
