"""Sanity-check a freshly built rates.json against the previous one before publishing.

    python -m rates.check NEW.json --previous OLD.json

Exits non-zero when the new file looks broken: too few rows or lenders compared with
last time (a bank outage or a runner IP being blocked), or rates outside a plausible band.
A failed check keeps the old data online instead of publishing a half-empty table.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

MIN_ROW_RATIO = 0.7
MIN_BRAND_RATIO = 0.7
MIN_ROWS = 1000
MIN_LENDERS = 50
# Totals hide a single missing lender, and these are the ones most clients bank with.
KEY_LENDERS = ["CommBank", "Westpac", "NATIONAL AUSTRALIA BANK", "ANZ", "ING BANK (Australia) Ltd"]


# What a build says about the loans. Left out: "fetchedAt", which always differs, and
# "brands", whose fetch errors are worded differently from one run to the next.
PUBLISHED = ("rows", "fees", "offset", "cashback", "moves", "held")


def same_data(new: dict, previous: dict) -> bool:
    """Whether a build has nothing to publish that the one before did not have.

    Not only the rates: a lender can change a fee or a cashback offer, and a product whose
    rates have to be held can appear, in a refresh when no rate moves.
    """
    return all(new.get(part) == previous.get(part) for part in PUBLISHED)


def _lenders(data: dict) -> int:
    return len({row["brand"] for row in data.get("rows", [])})


def _plausible(rate) -> bool:
    return isinstance(rate, (int, float)) and 2 <= rate <= 15


def problems(new: dict, previous: dict | None) -> list[str]:
    out: list[str] = []
    rows = new.get("rows", [])
    if len(rows) < MIN_ROWS:
        out.append(f"only {len(rows)} rows (minimum {MIN_ROWS})")
    # Absolute floors too, so a slow decline can't ratchet down refresh by refresh.
    if _lenders(new) < MIN_LENDERS:
        out.append(f"only {_lenders(new)} lenders (minimum {MIN_LENDERS})")
    present = {row["brand"] for row in rows}
    missing = [name for name in KEY_LENDERS if name not in present]
    if missing:
        out.append("missing key lenders: " + ", ".join(missing))
    bad = [r for r in rows if not _plausible(r.get("rate"))]
    if bad:
        out.append(f"{len(bad)} rows with a rate outside 2-15%")
    if previous:
        old_rows, old_lenders = len(previous.get("rows", [])), _lenders(previous)
        if old_rows and len(rows) < old_rows * MIN_ROW_RATIO:
            out.append(f"rows fell from {old_rows} to {len(rows)}")
        if old_lenders and _lenders(new) < old_lenders * MIN_BRAND_RATIO:
            out.append(f"lenders fell from {old_lenders} to {_lenders(new)}")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("new", type=Path)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args(argv)

    new = json.loads(args.new.read_text(encoding="utf-8"))
    previous = None
    if args.previous and args.previous.exists():
        previous = json.loads(args.previous.read_text(encoding="utf-8"))
    found = problems(new, previous)
    summary = f"{len(new.get('rows', []))} rows from {_lenders(new)} lenders"
    if found:
        print(f"rates check FAILED ({summary}): " + "; ".join(found), file=sys.stderr)
        return 1
    print(f"rates check ok: {summary}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
