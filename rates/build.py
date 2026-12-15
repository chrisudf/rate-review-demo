"""Build site/data/rates.json from live CDR data (or from a saved raw dump).

    python -m rates.build                       # fetch every bank, write site/data/rates.json
    python -m rates.build --save-raw raw.json   # also keep the raw product details
    python -m rates.build --from-raw raw.json   # rebuild offline from a saved dump
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from . import cdr
from .normalize import fee_key, has_offset, product_cashback, product_fees, product_rows

DEFAULT_OUT = Path(__file__).resolve().parent.parent / "site" / "data" / "rates.json"


def build(raw: list[dict], fetched_at: str) -> dict:
    """raw = [{"brand": name, "error": str|None, "products": [product detail, ...]}, ...]"""
    rows, brands, fees, offset, cashback = [], [], {}, [], {}
    for entry in sorted(raw, key=lambda e: e["brand"].lower()):
        brand_rows = []
        for product in entry["products"]:
            product_rate_rows = product_rows(entry["brand"], product)
            brand_rows += product_rate_rows
            if not product_rate_rows:
                continue  # fees and features only for products that have a rate to show
            key = fee_key(entry["brand"], product.get("productId"))
            if (product_fee := product_fees(product)) is not None:
                fees[key] = product_fee
            if has_offset(product):
                offset.append(key)
            if product_offer := product_cashback(product, fetched_at[:10]):
                cashback[key] = product_offer
        rows += brand_rows
        brands.append(
            {
                "name": entry["brand"],
                "products": len(entry["products"]),
                "rows": len(brand_rows),
                "error": entry.get("error"),
            }
        )
    return {
        "fetchedAt": fetched_at,
        "source": "Consumer Data Right public product reference data",
        "brands": brands,
        "fees": fees,
        "offset": sorted(set(offset)),
        "cashback": cashback,
        "rows": rows,
    }


def fetch_raw() -> list[dict]:
    brands = cdr.load_brands()
    print(f"{len(brands)} banking brands in the CDR register", file=sys.stderr)
    results = cdr.fetch_all(brands)
    return [{"brand": r.brand.name, "error": r.error, "products": r.products} for r in results]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--save-raw", type=Path)
    parser.add_argument("--from-raw", type=Path)
    args = parser.parse_args(argv)

    if args.from_raw:
        raw = json.loads(args.from_raw.read_text(encoding="utf-8"))
        fetched_at = datetime.fromtimestamp(args.from_raw.stat().st_mtime, timezone.utc)
    else:
        raw = fetch_raw()
        fetched_at = datetime.now(timezone.utc)
        if args.save_raw:
            args.save_raw.write_text(json.dumps(raw), encoding="utf-8")

    data = build(raw, fetched_at.isoformat(timespec="seconds"))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")

    with_rows = sum(1 for b in data["brands"] if b["rows"])
    failed = [b["name"] for b in data["brands"] if b["error"] and not b["products"]]
    print(f"{len(data['rows'])} rate rows from {with_rows} brands -> {args.out}", file=sys.stderr)
    if failed:
        print(f"unreachable ({len(failed)}): {', '.join(failed)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
