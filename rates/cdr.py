"""Fetch public home-loan product data from Australian banks via the Consumer Data Right.

Product reference data is public: no credentials, no customer data. Each bank publishes
its own endpoint (listed in the CDR register) and supports its own API versions, so every
request negotiates the version from the bank's 406 reply.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

REGISTER_URL = "https://api.cdr.gov.au/cdr-register/v1/banking/data-holders/brands/summary"
USER_AGENT = "rate-review-demo/0.1 (+public CDR product data)"
TIMEOUT = 30
MAX_PAGES = 20
RETRIES = 1
RETRY_DELAY = 3
# Versions tried, in order, when a bank's 406 reply does not say which it supports.
FALLBACK_VERSIONS = ["7", "6", "5", "4", "3", "2", "1"]


@dataclass
class Brand:
    name: str
    base_uri: str


@dataclass
class BrandResult:
    brand: Brand
    products: list[dict] = field(default_factory=list)
    error: str | None = None


class CdrError(Exception):
    pass


def _request_once(url: str, version: str) -> tuple[int, dict]:
    req = urllib.request.Request(
        url,
        headers={"x-v": version, "x-min-v": "1", "Accept": "application/json", "User-Agent": USER_AGENT},
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(body)
        except ValueError:
            return e.code, {"raw": body[:300]}


def _request(url: str, version: str) -> tuple[int, dict]:
    """One retry for network errors and 5xx: several small banks time out on the first handshake."""
    for attempt in range(RETRIES + 1):
        try:
            status, body = _request_once(url, version)
        except (OSError, ValueError):
            if attempt == RETRIES:
                raise
            time.sleep(RETRY_DELAY)
            continue
        if status >= 500 and attempt < RETRIES:
            time.sleep(RETRY_DELAY)
            continue
        return status, body
    raise CdrError("unreachable")


def supported_versions(error_body: dict) -> list[str]:
    """Pull the version numbers out of a CDR 406 'Unsupported Version' reply."""
    text = json.dumps(error_body)
    match = re.search(r"[Vv]ersions? (?:available|supported)[^0-9]*([0-9][0-9 ,\-and]*)", text)
    if not match:
        return []
    found = re.findall(r"\d+", match.group(1))
    # A range like "2-5" means every version in between.
    span = re.search(r"(\d+)\s*-\s*(\d+)", match.group(1))
    if span:
        lo, hi = int(span.group(1)), int(span.group(2))
        found = [str(v) for v in range(lo, hi + 1)]
    return sorted(set(found), key=int, reverse=True)


def get_json(url: str, cache: dict[str, str] | None = None, cache_key: str = "") -> dict:
    """GET a CDR endpoint, negotiating x-v. `cache` remembers the version that worked."""
    tried: list[str] = []
    first = (cache or {}).get(cache_key) or "99"
    queue = [first]
    while queue:
        version = queue.pop(0)
        if version in tried:
            continue
        tried.append(version)
        status, body = _request(url, version)
        if status == 200:
            if cache is not None:
                cache[cache_key] = version
            return body
        if status == 406:
            offered = [v for v in supported_versions(body) if v not in tried]
            queue = offered + [v for v in queue if v not in offered]
            if not offered and len(tried) == 1:
                queue += [v for v in FALLBACK_VERSIONS if v not in tried]
            continue
        raise CdrError(f"HTTP {status} from {url}")
    raise CdrError(f"no supported x-v for {url} (tried {', '.join(tried)})")


def load_brands() -> list[Brand]:
    body = get_json(REGISTER_URL)
    brands: dict[str, Brand] = {}
    for item in body.get("data", []):
        base = (item.get("productBaseUri") or item.get("publicBaseUri") or "").rstrip("/")
        name = (item.get("brandName") or "").strip()
        if base and name and "banking" in item.get("industries", ["banking"]):
            brands.setdefault(base, Brand(name=name, base_uri=base))
    return sorted(brands.values(), key=lambda b: b.name.lower())


def _with_query(url: str, **params: str) -> str:
    parts = urllib.parse.urlsplit(url)
    query = dict(urllib.parse.parse_qsl(parts.query))
    query.update(params)
    return urllib.parse.urlunsplit(parts._replace(query=urllib.parse.urlencode(query)))


def list_mortgage_products(brand: Brand, versions: dict[str, str]) -> list[dict]:
    url = _with_query(
        f"{brand.base_uri}/cds-au/v1/banking/products",
        **{"product-category": "RESIDENTIAL_MORTGAGES", "page-size": "100"},
    )
    products: list[dict] = []
    for _ in range(MAX_PAGES):
        body = get_json(url, versions, "list")
        page = body.get("data", {}).get("products", [])
        products += [p for p in page if p.get("productCategory") == "RESIDENTIAL_MORTGAGES"]
        nxt = (body.get("links") or {}).get("next")
        if not nxt or nxt == url:
            break
        url = nxt
    return products


def fetch_brand(brand: Brand) -> BrandResult:
    versions: dict[str, str] = {}
    result = BrandResult(brand=brand)
    try:
        listed = list_mortgage_products(brand, versions)
    except (CdrError, OSError, ValueError) as e:
        result.error = str(e)[:200]
        return result
    for item in listed:
        pid = item.get("productId")
        if not pid:
            continue
        url = f"{brand.base_uri}/cds-au/v1/banking/products/{urllib.parse.quote(pid, safe='')}"
        try:
            detail = get_json(url, versions, "detail").get("data")
        except (CdrError, OSError, ValueError) as e:
            result.error = f"detail {pid}: {str(e)[:150]}"
            continue
        if detail:
            result.products.append(detail)
    return result


def fetch_all(brands: list[Brand], workers: int = 12) -> list[BrandResult]:
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(fetch_brand, brands))
