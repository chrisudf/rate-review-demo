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


# --- fees -----------------------------------------------------------------------------------
#
# Banks list every fee a loan can ever attract (late payment, progress draws, guarantor changes).
# A refinance estimate needs only the ones every new borrower pays: what the lender charges to
# set the loan up, and what it charges each year to keep it. Both are picked by name.

# Fees that depend on something the borrower does or on the deal, or that are not the lender's.
# Government charges and the old lender's discharge fee are entered by the user as switching costs.
_FEE_EXCLUDED = re.compile(
    r"construct|split|top.?up|further|additional|increase|guarant|lock|switch|variation|progress"
    r"|bridg|discharge|release|insurance|lmi|stamp|government|govt|registration|valuation|portab"
    r"|substitut|consent|default|arrears|late|search|title|custody|statement|credit card|offset"
    r"|redraw|break|dishonou?r|cheque|deferred|exit|early",
    re.IGNORECASE,
)
# One fee of each kind is counted (the dearest), so alternatives listed side by side don't add up.
_FEE_UPFRONT_KINDS = [
    re.compile(r"application|establishment|approval|processing|set.?up|origination", re.IGNORECASE),
    re.compile(r"settlement|lodge?ment", re.IGNORECASE),
    re.compile(r"legal|solicitor|document", re.IGNORECASE),
]
_FEE_ONGOING = re.compile(
    r"annual|yearly|monthly|package|service fee|account.?keeping|admin|maintenance|loan account fee|facility fee|ongoing",
    re.IGNORECASE,
)
# Package fees are sometimes filed as UPFRONT ("Annual Package Fee").
_FEE_ONGOING_ANY_TYPE = re.compile(r"annual|yearly|monthly|package", re.IGNORECASE)


def _fee_amount(fee: dict) -> float | None:
    """A fixed dollar amount: `amount` in older API versions, `fixedAmount.amount` in newer ones."""
    value = fee.get("amount")
    if value in (None, ""):
        value = (fee.get("fixedAmount") or {}).get("amount")
    return _float(value)


def _fee_times_per_year(fee: dict, name: str) -> float | None:
    """How often a periodic fee is charged: 'P1M', 'P1Y', 'Monthly', or only the name says."""
    period = (fee.get("additionalValue") or "").strip()
    if months := duration_months(period):
        return 12 / months
    text = f"{period} {name}".lower()
    if "month" in text:
        return 12
    if "quarter" in text:
        return 4
    if re.search(r"annual|year|package", text):
        return 1
    return None


def product_fees(product: dict) -> dict | None:
    """Fees every borrower pays on this product, or None when the bank publishes no fee list.

    {"upfront": dollars to set the loan up, "annual": dollars a year to keep it,
     "items": [[name, dollars, "upfront" | "yearly"], ...], "more": True when a fee that counts
     has no fixed amount published}. An estimate: the rules are name heuristics.
    """
    fees = product.get("fees")
    if fees is None:
        return None
    upfront: dict[int, tuple[str, float]] = {}
    ongoing: tuple[str, float] | None = None
    more = False
    for fee in fees:
        name = re.sub(r"[_\s]+", " ", fee.get("name") or "").strip()
        if not name or _FEE_EXCLUDED.search(name):
            continue
        fee_type = fee.get("feeType")
        amount = _fee_amount(fee)
        is_ongoing = _FEE_ONGOING.search(name) and (
            fee_type == "PERIODIC" or (fee_type in ("UPFRONT", "EVENT", "OTHER") and _FEE_ONGOING_ANY_TYPE.search(name))
        )
        kind = next((i for i, pattern in enumerate(_FEE_UPFRONT_KINDS) if pattern.search(name)), None)
        if not is_ongoing and (fee_type not in ("UPFRONT", "EVENT") or kind is None):
            continue
        if amount is None:
            more = True  # a percentage or "varies": it counts, but we can't say how much
            continue
        if amount <= 0:
            continue
        if is_ongoing:
            times = _fee_times_per_year(fee, name)
            if times and (ongoing is None or amount * times > ongoing[1]):
                ongoing = (name, round(amount * times, 2))
        elif kind not in upfront or amount > upfront[kind][1]:
            upfront[kind] = (name, round(amount, 2))
    items = [[name, amount, "upfront"] for _, (name, amount) in sorted(upfront.items())]
    if ongoing:
        items.append([ongoing[0], ongoing[1], "yearly"])
    out = {
        "upfront": round(sum(amount for _, amount in upfront.values()), 2),
        "annual": ongoing[1] if ongoing else 0,
        "items": items,
    }
    if more:
        out["more"] = True
    return out


def fee_key(brand: str, product_id: str | None) -> str:
    """Key of a product in rates.json "fees", "offset" and "cashback". Product ids repeat across white-label brands."""
    return f"{brand}|{product_id}"


_MONEY = re.compile(r"\d[\d,]*(?:\.\d+)?")


# Conditions that leave out a loan lodged by a broker: the offer is for people who apply to
# the bank themselves ("applied for directly with ...", "our online application channel").
_DIRECT_ONLY = re.compile(
    r"\bappl(?:y|ied|ying|ications?)\b[^.]{0,40}\bdirect(?:ly)?\b"
    r"|\bdirect(?:ly)? (?:with|to|through|customers?|applications?)\b"
    r"|\bonline (?:applications?|cashback|offer)\b|\bappl(?:y|ied|ying) online\b"
    r"|\bin[- ]branch\b"
    r"|\bnot (?:available|eligible)\b[^.]{0,40}\bbrokers?\b"
    r"|\bexclud\w+\b[^.]{0,40}\bbrokers?\b"
    r"|\bbrokers?\b[^.]{0,30}\b(?:not eligible|ineligible|excluded)\b",
    re.IGNORECASE,
)


def cashback_direct_only(text: str) -> bool:
    """Do an offer's conditions limit it to direct or online applications?"""
    return bool(_DIRECT_ONLY.search(text or ""))


_REFINANCE = re.compile(r"refinanc|\bswitch(?:ing)? to\b|\bfrom another (?:lender|bank|financial institution)\b", re.IGNORECASE)
_PURCHASE = re.compile(r"\bpurchas|\bbuy(?:ing|ers?)?\b", re.IGNORECASE)


def cashback_purpose(text: str) -> str | None:
    """Who an offer's conditions limit it to: "refinance", "purchase", or None for both or unsaid."""
    refinance, purchase = bool(_REFINANCE.search(text or "")), bool(_PURCHASE.search(text or ""))
    if refinance == purchase:
        return None
    return "refinance" if refinance else "purchase"


# "$2,000 cashback"; "up to $2,500 cashback" is a headline, not a tier.
_TIER_AMOUNT = re.compile(r"(up to\s+)?\$\s?(\d[\d,]*)(?:\.\d+)?\s+cashback", re.IGNORECASE)
_LOAN = r"\$\s?(\d[\d,]{5,})"  # a loan size, not a cashback: "$250,000"
_LOAN_RANGE = re.compile(r"(?:from|between)\s+" + _LOAN + r"\s*(?:to|and|-|–)\s*" + _LOAN, re.IGNORECASE)
_LOAN_MIN = re.compile(
    r"(?:≥|>=|at least|greater than(?: or equal to)?|more than|over|above"
    r"|min(?:imum)?\.? loan (?:size|amount)(?: of| is)?:?)\s*" + _LOAN
    + r"|" + _LOAN + r"\s*(?:or more|or above|or greater|and above|and over|\+)",
    re.IGNORECASE,
)
_LOAN_MAX = re.compile(
    r"(?:≤|<=|up to|less than(?: or equal to)?|under|below|max(?:imum)?\.? loan (?:size|amount)(?: of| is)?:?)\s*" + _LOAN,
    re.IGNORECASE,
)
_LVR_MAX = re.compile(
    r"(?:max(?:imum)?\.?\s*LVR(?:\s*of)?"
    r"|LVR\)?\s*(?:of\s*)?(?:less than or equal to|equal to or less than|up to|no more than|≤|<=))"
    r"\s*(\d{2,3})(?:\.\d+)?\s*%",
    re.IGNORECASE,
)


def _dollars(text: str) -> float:
    return float(text.replace(",", ""))


def _tier_conditions(clause: str) -> dict:
    """Loan size and LVR limits written in one tier's wording."""
    out = {}
    if hit := _LOAN_RANGE.search(clause):
        out["minLoan"], out["maxLoan"] = _dollars(hit.group(1)), _dollars(hit.group(2))
    else:
        if hit := _LOAN_MIN.search(clause):
            out["minLoan"] = _dollars(hit.group(1) or hit.group(2))
        if hit := _LOAN_MAX.search(clause):
            out["maxLoan"] = _dollars(hit.group(1))
    if hit := _LVR_MAX.search(clause):
        out["maxLvr"] = float(hit.group(1))
    return out


def cashback_tiers(text: str, values: list[float]) -> list[dict]:
    """The tiers of one offer: [{"amount", "minLoan"?, "maxLoan"?, "maxLvr"?}, ...].

    A tier is each "$X cashback" in the wording, with the loan sizes and LVR written between it
    and the next one: "$2,000 cashback for loans ≥$250,000 with LVR of less than or equal to
    80%, or $2,500 cashback for loans ≥$500,000 ...". An offer that names no amount that way
    is one tier at the low end of its published value, with whatever limits the text states.
    """
    hits = [h for h in _TIER_AMOUNT.finditer(text) if not h.group(1) and 100 <= _dollars(h.group(2)) <= 20000]
    if not hits:
        return [{"amount": min(values), **_tier_conditions(text)}]
    ends = [h.start() for h in hits[1:]] + [len(text)]
    return [{"amount": _dollars(h.group(2)), **_tier_conditions(text[h.start() : end])} for h, end in zip(hits, ends)]


_MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
# "until the new application deadline of Sunday, 28 February 2027", "offer ends 30 June 2027".
# A bare "by" or "from" is left out: it as often introduces the day an offer starts.
_DATE = r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(" + "|".join(_MONTH_NAMES) + r")[a-z]*\.?,?\s+(\d{4})\b"
_CLOSING = re.compile(
    r"\b(?:until|deadline|clos(?:es|ing)|ends?|expir(?:es|y)|before|no later than|(?:appl(?:y|ied)|submit(?:ted)?) by)\b"
    r"[^.;]{0,60}?" + _DATE,
    re.IGNORECASE,
)
# The loan settling, as opposed to the application going in or the cashback being paid.
_SETTLES = r"\b(?:settle[sd]?|settlement|draw(?:n|s)? ?down|drawdown|fund(?:ed|s)?)\b"
_NOT_PAID = r"(?:(?!\b(?:paid|pay|payment|credited|deposited|received?)\b)[^.;])"
# "settle by 30 April 2027", "settlement must occur on or before 30 April 2027"
_SETTLE_BY = re.compile(_SETTLES + _NOT_PAID + r"{0,40}?\b(?:by|before|no later than)\b[^.;]{0,20}?" + _DATE, re.IGNORECASE)
# "must settle within 120 days of the loan application date", "drawdown within 180 days of applying"
_SETTLE_WITHIN = re.compile(_SETTLES + _NOT_PAID + r"{0,40}?\bwithin (\d{1,3}) (day|week|month)", re.IGNORECASE)


def _iso(hit, at: int) -> str | None:
    day, month, year = int(hit.group(at)), _MONTH_NAMES.index(hit.group(at + 1).lower()) + 1, int(hit.group(at + 2))
    return f"{year:04d}-{month:02d}-{day:02d}" if 1 <= day <= 31 and 2000 <= year <= 2100 else None


def cashback_until(text: str) -> str | None:
    """The last day an offer's wording gives for applying, as "2027-02-28", or None.

    A date the loan has to settle by is not one: cashback_settle reads those.
    """
    settling = [hit.span() for hit in _SETTLE_BY.finditer(text or "")]
    days = []
    for hit in _CLOSING.finditer(text or ""):
        if any(start <= hit.start() < end for start, end in settling):
            continue
        if day := _iso(hit, 1):
            days.append(day)
    return max(days) if days else None


def cashback_settle(text: str) -> dict | None:
    """When the loan has to settle to earn the cashback: {"days": 120}, {"by": "2027-04-30"}, both, or None.

    "days" counts from the application; "by" is a fixed last day.
    """
    out = {}
    if hit := _SETTLE_WITHIN.search(text or ""):
        days = int(hit.group(1)) * {"day": 1, "week": 7, "month": 30}[hit.group(2).lower()]
        if days > 0:
            out["days"] = days
    by = [day for hit in _SETTLE_BY.finditer(text or "") if (day := _iso(hit, 1))]
    if by:
        out["by"] = max(by)
    return out or None


_WITHIN = r"\bwithin (?:the first )?(\d{1,2}) (month|year)"
_TAKEN_BACK = r"(?:repayable|repaid|repay|clawed back|claw ?back|recovered|recover|refunded|refund|returned|forfeited|forfeit)"
# "50% of the cashback is repayable if the loan is discharged within 12 months"
_REPAY_SHARE = re.compile(r"(\d{1,3})\s*% of the cashback\b[^.]{0,40}?\b" + _TAKEN_BACK + r"\b[^.]{0,80}?" + _WITHIN, re.IGNORECASE)
# "The cashback must be repaid if the loan is closed within 2 years"
_REPAY_ALL = re.compile(r"\b" + _TAKEN_BACK + r"\b[^.]{0,100}?" + _WITHIN, re.IGNORECASE)
# "conditional on the loan being active for at least 12 months"
_REPAY_STAY = re.compile(
    r"\b(?:conditional on|must (?:remain|stay|be kept)|remains?|kept)\b[^.]{0,60}?\b(?:open|active)\b[^.]{0,20}?"
    r"\b(?:for )?(?:at least |a minimum of )?(\d{1,2}) (month|year)",
    re.IGNORECASE,
)


def cashback_repayable(text: str) -> dict | None:
    """When a cashback has to be given back: {"months": 12, "share": 0.5}, or None.

    "months" is how long the loan must stay; "share" is the part repayable if it leaves
    sooner, left out when the wording gives no figure (then assume all of it).
    """
    months = lambda hit, at: int(hit.group(at)) * (12 if hit.group(at + 1).lower() == "year" else 1)
    if hit := _REPAY_SHARE.search(text or ""):
        share = int(hit.group(1))
        if 0 < share <= 100:
            return {"months": months(hit, 2), "share": share / 100}
    if hit := _REPAY_ALL.search(text or "") or _REPAY_STAY.search(text or ""):
        return {"months": months(hit, 1)}
    return None


def product_cashback(product: dict, on: str | None = None) -> dict | None:
    """Cashback offers a refinancing borrower might get, or None.

    {"min": dollars, "max": dollars, "info": [the bank's conditions, ...], "open": {...} | None,
     "tiers": [{"amount", "minLoan"?, "maxLoan"?, "maxLvr"?, "direct"?, "until"?, "repay"?, "settle"?}, ...]}.
    "settle" is cashback_settle's reading: how soon the loan has to settle to earn the offer.
    "repay" is cashback_repayable's reading of the offer: what goes back if the loan leaves early.
    `on` is the day the data was fetched ("2026-12-15"): an offer whose wording gives a closing
    date before it is left out. A later closing date stays on the offer's tiers as "until".
    Banks publish one CASHBACK_OFFER feature per tier ("$2,000 for loans from $400,000",
    "$3,000 for $700,000 or more"), several tiers in one, or a range ("2,500-3,000"); "min" and
    "max" span them all and "tiers" says which loan gets what (see cashback_tiers). Offers for
    first-home buyers or for purchases only are left out: every move this tool prices is a
    refinance. "open" is the same range over the offers whose conditions do not limit them to
    direct or online applications, the ones a broker-lodged loan might get; None when every
    offer is direct only. An offer that says nothing about the channel counts as open, and
    its tiers carry no "direct".
    """
    amounts, open_amounts, info, tiers = [], [], [], {}
    for feature in product.get("features") or []:
        if (feature.get("featureType") or "").upper() != "CASHBACK_OFFER":
            continue
        text = re.sub(r"\s+", " ", feature.get("additionalInfo") or "").strip()
        if re.search(r"first[- ]home", text, re.IGNORECASE) or cashback_purpose(text) == "purchase":
            continue
        values = [float(v.replace(",", "")) for v in _MONEY.findall(feature.get("additionalValue") or "")]
        values = [v for v in values if 100 <= v <= 20000]  # dollars, not a percentage or a typo
        if not values:
            continue
        until = cashback_until(text)
        if on and until and until < on:
            continue
        direct = cashback_direct_only(text)
        repay = cashback_repayable(text)
        settle = cashback_settle(text)
        if on and settle and settle.get("by", on) < on:
            continue
        offer_tiers = cashback_tiers(text, values)
        values += [tier["amount"] for tier in offer_tiers]
        amounts += values
        if not direct:
            open_amounts += values
        for tier in offer_tiers:
            if direct:
                tier["direct"] = True
            if until:
                tier["until"] = until
            if repay:
                tier["repay"] = repay
            if settle:
                tier["settle"] = settle
            # Two amounts published for the same loans (seen: $2,000 and $3,000 both "from
            # $250,000 to $499,999"): one is a typo, so count the lower.
            limits = tuple(tier.get(k) for k in ("minLoan", "maxLoan", "maxLvr", "direct"))
            if limits not in tiers or tier["amount"] < tiers[limits]["amount"]:
                tiers[limits] = tier
        if text and text[:240] not in info:
            info.append(text[:240])
    if not amounts:
        return None
    return {
        "min": min(amounts),
        "max": max(amounts),
        "info": info[:3],
        "open": {"min": min(open_amounts), "max": max(open_amounts)} if open_amounts else None,
        "tiers": sorted(tiers.values(), key=lambda tier: (tier["amount"], tier.get("minLoan") or 0)),
    }


_NAME_NO_OFFSET = re.compile(r"\b(no|non|without)[- ]?offset\b", re.IGNORECASE)
_NAME_OFFSET = re.compile(r"\boffset\b", re.IGNORECASE)


def has_offset(product: dict) -> bool:
    """Can an offset account be linked to this product?

    Banks say so with an OFFSET feature, in the product name ("Offset Home Loan"), or both.
    A name that rules it out ("No Offset Mortgage") wins over everything else.
    """
    name = product.get("name") or ""
    if _NAME_NO_OFFSET.search(name):
        return False
    if _NAME_OFFSET.search(name):
        return True
    return any((feature.get("featureType") or "").upper() == "OFFSET" for feature in product.get("features") or [])


def _dedupe(rows: list[dict]) -> list[dict]:
    seen, out = set(), []
    for row in rows:
        key = tuple(row[k] for k in ("type", "fixedMonths", "rate", "purpose", "repayment", "lvrMin", "lvrMax", "balMin", "balMax"))
        if key not in seen:
            seen.add(key)
            out.append(row)
    return out
