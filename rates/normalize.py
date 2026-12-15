"""Turn CDR product details into flat, comparable home-loan rate rows.

Banks fill the same CDR fields in different ways (LVR as 0.8 or 80, fixed terms as P2Y or
P24M, tier names in free text). This module irons that out and drops products whose
headline rate is not a fair comparison for an ordinary refinance (bridging, construction,
green/upgrade top-ups, lines of credit and so on).
"""

from __future__ import annotations

import re

RATE_TYPES = {"VARIABLE", "FIXED"}
PURPOSES = {"OWNER_OCCUPIED": "OO", "INVESTMENT": "INV"}
REPAYMENTS = {"PRINCIPAL_AND_INTEREST": "PI", "INTEREST_ONLY": "IO"}

# Product-name words that mark loans an ordinary refinancing borrower can't get, or whose
# rate isn't comparable. Matched as whole words / phrases, case-insensitive.
EXCLUDED_NAME_PATTERNS = [
    r"bridging",
    r"construction",
    r"reverse",
    r"equity",
    r"line of credit",
    r"upgrades?",
    r"green",
    r"sustainab\w*",
    r"smsf",
    r"self[- ]managed",
    r"commercial",
    r"business",
    r"land",
    r"lo[w]? ?doc",
    r"first home",
    r"staff",
    r"employee",
    r"car loan",
    r"personal loan",
    # Eligibility-restricted: veterans, defence, essential workers, scheme-only loans.
    r"veterans?",
    r"defen[cs]e",
    r"military",
    r"essential worker",
    r"government",
    r"govt",
    r"eco",
    r"clean energy",
]
_EXCLUDED_RE = re.compile(r"\b(" + "|".join(EXCLUDED_NAME_PATTERNS) + r")\b", re.IGNORECASE)

# Brands whose home loans are only for a closed group (business banking, medical professionals).
EXCLUDED_BRANDS = {"BOQ Specialist", "CBA - CommBiz", "HSBC Bank Australia Limited – Wholesale Banking"}

# Published rates outside this band are data errors (we saw 0.0 and placeholder values).
MIN_RATE = 0.02
MAX_RATE = 0.15


def excluded_product(name: str) -> bool:
    return bool(_EXCLUDED_RE.search(name or ""))


def _float(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def duration_months(value: str | None) -> int | None:
    """ISO-8601 duration ('P2Y', 'P24M', 'P1Y6M') to whole months."""
    if not value:
        return None
    match = re.fullmatch(r"P(?:(\d+)Y)?(?:(\d+)M)?(?:\d+D)?", value.strip().upper())
    if not match or not (match.group(1) or match.group(2)):
        return None
    return int(match.group(1) or 0) * 12 + int(match.group(2) or 0)


def _lvr_band(lo, hi) -> tuple[float | None, float | None]:
    """LVR tier bounds as percentages. Banks publish 0.8, 0.800000 or 80.

    The scale is decided once per tier: Woolworths publishes min "1", max "80", where 1 is
    already a percentage. Scaling each bound alone would turn that into 100-80.
    """
    lo_n, hi_n = _float(lo), _float(hi)
    present = [n for n in (lo_n, hi_n) if n is not None]
    factor = 1 if any(n > 1.5 for n in present) else 100
    scale = lambda n: None if n is None else round(n * factor, 2)  # noqa: E731
    return scale(lo_n), scale(hi_n)


_NAME_LVR_RANGE = re.compile(r"\b(\d{2})\s*%?\s*-\s*(\d{2})\s*%?\s*LVR\b", re.IGNORECASE)
_NAME_LVR_SINGLE = re.compile(
    r"(?P<prefix>\bup to|\bunder|\bbelow|\babove|\bover|\bgreater than|\bmore than|>=?|<=?)?\s*\b(?P<n>\d{2})\s*%?\s*LVR\b",
    re.IGNORECASE,
)
_ABOVE_PREFIXES = {"above", "over", "greater than", "more than", ">", ">="}


def name_lvr(name: str) -> tuple[float | None, float | None]:
    """LVR band written into a product name ('60-80LVR', '60LVR', 'up to 70% LVR', '>90 LVR').

    Some banks split products by LVR in the name and publish no LVR tier at all.
    A bare number or 'up to' is a cap; 'above', 'over' and '>' are a floor.
    """
    if match := _NAME_LVR_RANGE.search(name or ""):
        return float(match.group(1)), float(match.group(2))
    if match := _NAME_LVR_SINGLE.search(name or ""):
        number = float(match.group("n"))
        prefix = (match.group("prefix") or "").strip().lower()
        if prefix in _ABOVE_PREFIXES:
            return number + 0.01, None
        return None, number
    return None, None


_NAME_OO = re.compile(r"\b(owner[- ]?occ\w*|ooc|o/o)\b", re.IGNORECASE)
_NAME_INV = re.compile(r"\b(invest\w*|inv)\b", re.IGNORECASE)
_NAME_PI = re.compile(r"(\bp\s*&\s*i\b|\bpi\b|principal\s+(?:and|&)\s+interest)", re.IGNORECASE)
_NAME_IO = re.compile(r"\b(io|interest[- ]only)\b", re.IGNORECASE)


def _one_of(name: str, options: dict[str, re.Pattern]) -> str | None:
    hits = [code for code, pattern in options.items() if pattern.search(name or "")]
    return hits[0] if len(hits) == 1 else None


def name_purpose(name: str) -> str | None:
    """'OO' or 'INV' when the product name says so unambiguously."""
    return _one_of(name, {"OO": _NAME_OO, "INV": _NAME_INV})


def name_repayment(name: str) -> str | None:
    """'PI' or 'IO' when the product name says so unambiguously."""
    return _one_of(name, {"PI": _NAME_PI, "IO": _NAME_IO})


def _bounds(tiers: list[dict] | None, name: str = "") -> dict:
    out = {"lvrMin": None, "lvrMax": None, "balMin": None, "balMax": None}
    has_lvr_tier = False
    for tier in tiers or []:
        unit = (tier.get("unitOfMeasure") or "").upper()
        lo, hi = tier.get("minimumValue"), tier.get("maximumValue")
        if unit == "PERCENT":
            has_lvr_tier = True
            out["lvrMin"], out["lvrMax"] = _lvr_band(lo, hi)
        elif unit == "DOLLAR":
            out["balMin"], out["balMax"] = _float(lo), _float(hi)
    if not has_lvr_tier:
        out["lvrMin"], out["lvrMax"] = name_lvr(name)
    return out


def product_rows(brand: str, product: dict) -> list[dict]:
    """Comparable rate rows for one product (empty when the product is excluded)."""
    name = (product.get("name") or "").strip()
    if brand in EXCLUDED_BRANDS or excluded_product(name):
        return []
    url = product.get("applicationUri") or (product.get("additionalInformation") or {}).get("overviewUri")
    purpose_in_name, repayment_in_name = name_purpose(name), name_repayment(name)
    rows = []
    for rate in product.get("lendingRates") or []:
        rate_type = rate.get("lendingRateType")
        value = _float(rate.get("rate"))
        if rate_type not in RATE_TYPES or value is None or not MIN_RATE <= value <= MAX_RATE:
            continue
        # Fill a missing purpose/repayment from the product name; drop rows where the name
        # and the fields disagree (seen: "... OOC PI" published as investment interest-only).
        purpose = PURPOSES.get(rate.get("loanPurpose"), "ANY")
        repayment = REPAYMENTS.get(rate.get("repaymentType"), "ANY")
        if purpose_in_name and purpose not in ("ANY", purpose_in_name):
            continue
        if repayment_in_name and repayment not in ("ANY", repayment_in_name):
            continue
        purpose = purpose if purpose != "ANY" else purpose_in_name or "ANY"
        repayment = repayment if repayment != "ANY" else repayment_in_name or "ANY"
        comparison = _float(rate.get("comparisonRate"))
        fixed_months = duration_months(rate.get("additionalValue")) if rate_type == "FIXED" else None
        if rate_type == "FIXED" and fixed_months is None:
            continue
        # A variable rate on a fixed-rate product is the revert rate after the fixed term,
        # not a variable loan anyone can take out today.
        # Products that name both ("Fixed or Variable") keep their variable rates.
        if (
            rate_type == "VARIABLE"
            and re.search(r"\bfixed\b", name, re.IGNORECASE)
            and not re.search(r"\bvariable\b", name, re.IGNORECASE)
        ):
            continue
        row = {
            "brand": brand,
            "product": name,
            "productId": product.get("productId"),
            "type": rate_type,
            "fixedMonths": fixed_months,
            "rate": round(value * 100, 3),
            "comparisonRate": round(comparison * 100, 3) if comparison and MIN_RATE <= comparison <= MAX_RATE else None,
            "purpose": purpose,
            "repayment": repayment,
            "url": rate.get("additionalInfoUri") or url,
        }
        row.update(_bounds(rate.get("tiers"), name))
        rows.append(row)
    return _dedupe(rows)


def _dedupe(rows: list[dict]) -> list[dict]:
    seen, out = set(), []
    for row in rows:
        key = tuple(row[k] for k in ("type", "fixedMonths", "rate", "purpose", "repayment", "lvrMin", "lvrMax", "balMin", "balMax"))
        if key not in seen:
            seen.add(key)
            out.append(row)
    return out
