// Pure comparison logic: no DOM, so it runs the same in the browser and under `node --test`.

const DISPLAY_NAMES = {
  "NATIONAL AUSTRALIA BANK": "NAB",
  "ING BANK (Australia) Ltd": "ING",
  "Macquarie Bank Limited": "Macquarie",
  "Bank of Queensland Limited": "BOQ",
  "Auswide Bank Ltd": "Auswide Bank",
  "BNK Bank (Goldfields Money/BCHL)": "BNK Bank",
};

// What brokers type in a CSV -> the CDR brand name.
const LENDER_ALIASES = {
  nab: "NATIONAL AUSTRALIA BANK",
  "national australia bank": "NATIONAL AUSTRALIA BANK",
  cba: "CommBank",
  "commonwealth bank": "CommBank",
  commbank: "CommBank",
  ing: "ING BANK (Australia) Ltd",
  boq: "Bank of Queensland Limited",
  "bank of queensland": "Bank of Queensland Limited",
  macquarie: "Macquarie Bank Limited",
  stgeorge: "St.George Bank",
  "st george": "St.George Bank",
  "st.george": "St.George Bank",
  amp: "AMP - My AMP",
  "anz plus": "ANZ Plus",
};

export function displayName(brand) {
  return DISPLAY_NAMES[brand] ?? brand;
}

const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Map a lender name as typed ("NAB", "Commonwealth Bank") to a CDR brand name, or null. */
export function resolveLender(input, brandNames) {
  const key = squash(input);
  if (!key) return null;
  const alias = LENDER_ALIASES[key] ?? LENDER_ALIASES[String(input).toLowerCase().trim()];
  if (alias && brandNames.includes(alias)) return alias;
  const exact = brandNames.find((b) => squash(b) === key || squash(displayName(b)) === key);
  if (exact) return exact;
  const prefix = brandNames.filter((b) => squash(b).startsWith(key + " "));
  return prefix.length === 1 ? prefix[0] : null;
}

/**
 * Autocomplete: lenders matching what has been typed so far, best match first.
 * Matches the display name, the CDR name and the aliases above ("cba", "commonw" -> CommBank).
 * Equal matches keep the order of `brandNames`.
 * Every typed word must start a word of the name; a name that starts with the query ranks first.
 */
export function suggestLenders(input, brandNames, { limit = 8 } = {}) {
  const query = squash(input);
  if (!query) return [];
  const words = query.split(" ");
  const score = (name) => {
    if (name === query) return 0;
    if (name.startsWith(query)) return 1;
    const parts = name.split(" ");
    if (words.every((w) => parts.some((p) => p.startsWith(w)))) return 2;
    // "stgeorge", "mestate": ignore the spaces, but only once there is enough to go on.
    return query.length >= 3 && name.replaceAll(" ", "").includes(query.replaceAll(" ", "")) ? 3 : Infinity;
  };
  return brandNames
    .map((brand) => {
      const aliases = Object.keys(LENDER_ALIASES).filter((a) => LENDER_ALIASES[a] === brand);
      const names = [displayName(brand), brand, ...aliases].map(squash);
      return { brand, score: Math.min(...names.map(score)) };
    })
    .filter((m) => m.score < Infinity)
    .sort((a, b) => a.score - b.score) // stable: equal matches keep the caller's order
    .slice(0, limit)
    .map((m) => m.brand);
}

/** Monthly repayment. Interest-only = interest; P&I = standard amortising payment. */
export function monthlyRepayment(balance, annualRatePct, years, repayment = "PI") {
  const r = annualRatePct / 100 / 12;
  if (repayment === "IO") return balance * r;
  const n = Math.max(1, Math.round(years * 12));
  if (r === 0) return balance / n;
  return (balance * r) / (1 - Math.pow(1 + r, -n));
}

/**
 * Does a rate row apply to this loan?
 * profile: {purpose: "OO"|"INV", repayment: "PI"|"IO", lvr, balance, type: "VARIABLE"|"FIXED", fixedMonths, offset}
 * `offset: true` keeps only products an offset account can be linked to (`row.offset`).
 */
export function matches(row, profile) {
  if (row.type !== (profile.type ?? "VARIABLE")) return false;
  if (profile.offset && !row.offset) return false;
  if (row.type === "FIXED" && row.fixedMonths !== profile.fixedMonths) return false;
  if (row.purpose !== "ANY" && row.purpose !== profile.purpose) return false;
  if (row.repayment !== "ANY" && row.repayment !== profile.repayment) return false;
  const lvr = profile.lvr;
  if (lvr != null && !Number.isNaN(lvr)) {
    if (row.lvrMin != null && lvr < row.lvrMin) return false;
    if (row.lvrMax != null && lvr > row.lvrMax) return false;
  }
  const bal = profile.balance;
  if (bal != null && !Number.isNaN(bal)) {
    if (row.balMin != null && bal < row.balMin) return false;
    if (row.balMax != null && bal > row.balMax) return false;
  }
  return true;
}

const byRate = (a, b) =>
  a.rate - b.rate || (a.comparisonRate ?? 99) - (b.comparisonRate ?? 99) || a.brand.localeCompare(b.brand);

/**
 * Cheapest matching row per lender, cheapest lender first.
 * `panel` (a Set of brand names) keeps only lenders the broker can write loans with; null = all.
 */
export function bestOffers(rows, profile, { limit = 10, brand = null, panel = null } = {}) {
  const best = new Map();
  for (const row of rows) {
    if (brand && row.brand !== brand) continue;
    if (panel && !panel.has(row.brand)) continue;
    if (!matches(row, profile)) continue;
    const cur = best.get(row.brand);
    if (!cur || byRate(row, cur) < 0) best.set(row.brand, row);
  }
  return [...best.values()].sort(byRate).slice(0, limit);
}

/** Savings from moving `loan` ({balance, years, repayment, rate}) to `offer`. */
export function savings(loan, offerRate) {
  const now = monthlyRepayment(loan.balance, loan.rate, loan.years, loan.repayment);
  const then = monthlyRepayment(loan.balance, offerRate, loan.years, loan.repayment);
  return { monthly: now - then, annual: (now - then) * 12, gap: loan.rate - offerRate };
}

/** Key of a product in the data's `fees` map. Product ids repeat across white-label brands. */
export const feeKey = (row) => `${row.brand}|${row.productId}`;

/**
 * What a move saves once fees are counted.
 *  monthly:          repayment saving per month, from `savings`.
 *  fees:             the target product's {upfront, annual}, or null when the lender publishes none.
 *  switchCost:       leaving the old lender plus government charges; paid only when the lender changes.
 *  currentAnnualFee: what the loan costs to keep today.
 * breakEvenMonths is Infinity when the yearly fees eat the whole saving.
 */
export function netSavings(monthly, fees, { switchCost = 0, currentAnnualFee = 0, sameLender = false } = {}) {
  const annualFee = fees?.annual ?? 0;
  const upfront = sameLender ? 0 : switchCost + (fees?.upfront ?? 0);
  const netMonthly = monthly - (annualFee - currentAnnualFee) / 12;
  return {
    upfront,
    annualFee,
    netMonthly,
    firstYear: netMonthly * 12 - upfront,
    breakEvenMonths: netMonthly > 0 ? upfront / netMonthly : Infinity,
    feesKnown: fees != null,
  };
}

/**
 * What one lender offers for this loan: its cheapest variable products (one row per product)
 * and its cheapest fixed rate for each term, shortest term first.
 */
export function lenderDeals(rows, loan, brand, { variableLimit = 3 } = {}) {
  const own = rows.filter((r) => r.brand === brand);
  const cheapestPer = (list, key) => {
    const best = new Map();
    for (const row of [...list].sort(byRate)) if (!best.has(key(row))) best.set(key(row), row);
    return [...best.values()];
  };
  const variable = own.filter((r) => matches(r, { ...loan, type: "VARIABLE" }));
  const fixed = own.filter((r) => matches(r, { ...loan, type: "FIXED", fixedMonths: r.fixedMonths }));
  return {
    variable: cheapestPer(variable, (r) => r.product).slice(0, variableLimit),
    fixed: cheapestPer(fixed, (r) => r.fixedMonths).sort((a, b) => a.fixedMonths - b.fixedMonths),
  };
}

/**
 * One loan against the market and against its own lender.
 * `panel` limits the market offers; the current lender is always checked, on the panel or not,
 * because a repricing ask needs no accreditation.
 */
export function checkLoan(rows, loan, { limit = 10, panel = null, fees = null, switchCost = 0 } = {}) {
  // `fees` is the data's fee map; `loan.annualFee` is what the loan costs to keep today.
  const offer = (row) => {
    const gross = savings(loan, row.rate);
    const net = netSavings(gross.monthly, fees?.[feeKey(row)] ?? null, {
      switchCost,
      currentAnnualFee: loan.annualFee || 0,
      sameLender: row.brand === loan.lender,
    });
    return { row, ...gross, net };
  };
  const offers = bestOffers(rows, loan, { limit, panel }).map(offer);
  const lenderRow = loan.lender ? bestOffers(rows, loan, { limit: 1, brand: loan.lender })[0] : null;
  return { offers, best: offers[0] ?? null, atLender: lenderRow ? offer(lenderRow) : null };
}

// Keys are squashed: lower case, punctuation and runs of spaces -> one space ("Owner-Occupied" -> "owner occupied").
const PURPOSES = {
  oo: "OO",
  ooc: "OO",
  owner: "OO",
  "owner occupied": "OO",
  "owner occupier": "OO",
  "owner occ": "OO",
  inv: "INV",
  investment: "INV",
  investor: "INV",
};
const YES = new Set(["y", "yes", "true", "1", "offset"]);
const REPAYMENTS = {
  pi: "PI",
  "p i": "PI",
  "principal and interest": "PI",
  "principal interest": "PI",
  io: "IO",
  "i o": "IO",
  "interest only": "IO",
};
// Rates below this are almost certainly fractions (0.0689 typed for 6.89%).
const MIN_RATE_PCT = 1;
// Gaps are differences of two-decimal rates; this absorbs float noise like 0.2499999999999991.
const GAP_EPSILON = 1e-9;

/** CSV text -> array of objects keyed by lower-case header. Handles quoted fields. */
export function parseCsv(text) {
  const records = [];
  let field = "";
  let record = [];
  let quoted = false;
  const src = String(text).replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      record.push(field);
      field = "";
      if (record.some((f) => f.trim() !== "")) records.push(record);
      record = [];
    } else field += ch;
  }
  record.push(field);
  if (record.some((f) => f.trim() !== "")) records.push(record);
  if (!records.length) return [];
  // "Years Left", "LVR %" -> "years_left", "lvr"
  const header = records[0].map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, ""),
  );
  return records.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const num = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(n) ? n : NaN;
};

/** Validate one CSV row into a loan, or return {error}. */
export function toLoan(rec, brandNames) {
  const loan = {
    client: rec.client || rec.name || "",
    lenderInput: rec.lender || "",
    lender: resolveLender(rec.lender, brandNames),
    balance: num(rec.balance),
    rate: num(rec.rate),
    years: num(rec.years_left ?? rec.years),
    lvr: num(rec.lvr),
    annualFee: num(rec.annual_fee) || 0, // optional column: package or service fees paid today
    offset: YES.has(squash(rec.offset)), // optional column: the client uses an offset account
    purpose: PURPOSES[squash(rec.purpose)] ?? null,
    repayment: REPAYMENTS[squash(rec.repayment)] ?? null,
    type: "VARIABLE",
  };
  const problems = [];
  if (!(loan.balance > 0)) problems.push("balance");
  if (!(loan.rate >= MIN_RATE_PCT && loan.rate < 20)) problems.push("rate (as a percentage, e.g. 6.89)");
  if (!(loan.years > 0)) problems.push("years_left");
  if (!loan.purpose) problems.push("purpose");
  if (!loan.repayment) problems.push("repayment");
  if (Number.isNaN(loan.lvr)) loan.lvr = null;
  return problems.length ? { ...loan, error: `check ${problems.join(", ")}` } : loan;
}

/**
 * Scan a book of variable-rate loans. A client is flagged when a cheaper rate exists:
 *  - "Ask lender to reprice": their own lender publishes a rate at least `threshold` lower.
 *  - "Refinance candidate":   only another lender is at least `threshold` lower.
 * With a `panel`, refinance targets come from panel lenders only; repricing is unaffected.
 * The flag is decided on the rate gap alone; `target.net` then says what is left after fees.
 */
export function scanBook(records, rows, brandNames, { threshold = 0.25, panel = null, fees = null, switchCost = 0 } = {}) {
  const results = records.map((rec) => {
    const loan = toLoan(rec, brandNames);
    if (loan.error) return { loan, status: "error", note: loan.error, annual: 0 };
    const { best, atLender } = checkLoan(rows, loan, { limit: 1, panel, fees, switchCost });
    if (!best && !atLender) {
      const note = panel ? "no matching published rate on the panel" : "no matching published rate";
      return { loan, status: "none", note, annual: 0 };
    }
    let status = "ok";
    let target = best ?? atLender;
    if (atLender && atLender.gap >= threshold - GAP_EPSILON) {
      status = "reprice";
      target = atLender;
    } else if (best && best.gap >= threshold - GAP_EPSILON) {
      status = "refinance";
    }
    const notes = [];
    if (loan.lenderInput && !loan.lender) notes.push(`no published rates for "${loan.lenderInput}" in this data`);
    // Without an LVR every tier matches, so the target may be a low-LVR rate the client can't get.
    if (loan.lvr == null && status !== "ok") notes.push("LVR unknown: target assumes the best LVR tier");
    if (status === "refinance" && target.net.firstYear < 0) {
      notes.push(
        target.net.breakEvenMonths === Infinity
          ? "yearly fees outweigh the lower rate"
          : `costs take ${Math.ceil(target.net.breakEvenMonths)} months to recover`,
      );
    }
    const note = notes.join("; ");
    return { loan, best, atLender, status, target, annual: status === "ok" ? 0 : target.annual, note };
  });
  const order = { reprice: 0, refinance: 1, ok: 2, none: 3, error: 4 };
  return results.sort((a, b) => order[a.status] - order[b.status] || b.annual - a.annual);
}
