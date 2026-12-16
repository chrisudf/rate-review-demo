// Pure comparison logic: no DOM, so it runs the same in the browser and under `node --test`.
// Every text made here for a person to read goes through t(), which gives it in the language
// in use (i18n.mjs); the Chinese is in lang/zh-logic.mjs, under the English text.
import { t, N_ } from "./i18n.mjs";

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
 *  cashback:         dollars the new lender pays on settlement; like the costs, only on a move.
 *  breakCost:        what the current lender charges to end a fixed term early; paid even
 *                    when the loan stays with that lender.
 * breakEvenMonths is Infinity when the yearly fees eat the whole saving.
 */
export function netSavings(
  monthly,
  fees,
  { switchCost = 0, currentAnnualFee = 0, sameLender = false, cashback = 0, breakCost = 0 } = {},
) {
  const annualFee = fees?.annual ?? 0;
  const upfront = (sameLender ? 0 : switchCost + (fees?.upfront ?? 0)) + breakCost;
  const back = sameLender ? 0 : cashback;
  const netMonthly = monthly - (annualFee - currentAnnualFee) / 12;
  return {
    upfront,
    cashback: back,
    annualFee,
    netMonthly,
    firstYear: netMonthly * 12 - upfront + back,
    breakEvenMonths: netMonthly > 0 ? Math.max(0, upfront - back) / netMonthly : Infinity,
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
 * The lender's cheapest variable rate when the offset account is given up, or null when that
 * saves nothing. Asking for an offset hides such a product; the page has to say it is there.
 */
export function cheaperWithoutOffset(rows, loan, brand) {
  if (!loan.offset) return null;
  const at = (offset) => bestOffers(rows, { ...loan, type: "VARIABLE", offset }, { brand, limit: 1 })[0] ?? null;
  const without = at(false);
  const withOffset = at(true);
  return without && (!withOffset || withOffset.rate - without.rate >= 0.005) ? without : null;
}

/** How far above the middle of the market a published rate has to be to look like a list price. */
const LIST_PRICE_GAP = 1;

/**
 * Some lenders publish only the price before any discount (ANZ's standard variable with offset,
 * Great Southern Bank). Returns the market's middle rate for this loan when `rate` is at least
 * a point above it, else null. The middle is the median of every lender's cheapest match.
 */
export function listPriceAgainst(rows, loan, rate) {
  const rates = bestOffers(rows, { ...loan, type: "VARIABLE" }, { limit: Infinity }).map((r) => r.rate);
  if (rates.length < 5) return null; // too few to speak of a middle
  const half = rates.length >> 1;
  const middle = rates.length % 2 ? rates[half] : (rates[half - 1] + rates[half]) / 2;
  return rate - middle >= LIST_PRICE_GAP - 1e-9 ? middle : null;
}

/**
 * One loan against the market and against its own lender.
 * `panel` limits the market offers; the current lender is always checked, on the panel or not,
 * because a repricing ask needs no accreditation.
 */
/** Has a tier's offer closed? `tier.until` is its last day ("2027-02-28"); `today` a Date or null. */
/**
 * Brands that are one bank or one banking group, by CDR brand name. A cashback is paid for a
 * loan that comes in from outside ("external refinance", "refinance from another financial
 * institution"), so a move between two brands of a group is priced without one. Brands that
 * only share a funder (white labels) are not grouped.
 */
const LENDER_GROUPS = {
  "Westpac Group": ["Westpac", "St.George Bank", "Bank of Melbourne", "BankSA"],
  "Commonwealth Bank group": ["CommBank", "Bankwest", "Unloan"],
  "NAB group": ["NATIONAL AUSTRALIA BANK", "Ubank"],
  "ANZ group": ["ANZ", "ANZ Plus", "Suncorp Bank"],
  "BOQ Group": ["Bank of Queensland Limited", "Virgin Money", "ME Bank - ME Go", "BOQ Specialist"],
  "Bendigo and Adelaide Bank": ["Bendigo Bank", "Up"],
  "NGM Group": ["Greater Bank", "Newcastle Permanent"],
  "Teachers Mutual Bank group": ["Teachers Mutual Bank", "Firefighters Mutual Bank", "Health Professionals Bank", "UniBank"],
  "P&N Group": ["P&N Bank", "BCU Bank"],
  "MyState group": ["MyState Bank", "Auswide Bank Ltd"],
  "Community First Bank": ["CommFCU", "Easy Street"],
  "Police Bank": ["Police Bank", "Border Bank"],
  "AMP Bank": ["AMP - My AMP", "AMP Bank GO"],
};
const GROUP_OF = new Map(Object.entries(LENDER_GROUPS).flatMap(([group, brands]) => brands.map((b) => [b, group])));

/** The banking group a CDR brand belongs to ("BOQ Group"), or null for a brand on its own. */
export const lenderGroup = (brand) => GROUP_OF.get(brand) ?? null;

/** True when two brands are the same lender or belong to one banking group. */
export function sameGroup(a, b) {
  if (!a || !b) return false;
  return a === b || (lenderGroup(a) != null && lenderGroup(a) === lenderGroup(b));
}

/**
 * The last day (a day number) a loan can settle and still earn a tier, or null for no limit:
 * the tier's own settle-by date, or the last day to apply plus the days allowed from there.
 */
export function lastSettlement(tier) {
  const settle = tier.settle;
  if (!settle) return null;
  const days = [];
  if (settle.by) days.push(parseDate(settle.by));
  if (settle.days && tier.until) days.push(parseDate(tier.until) + settle.days);
  return days.length ? Math.min(...days) : null;
}

/** A tier's `settle` ({days?, by?}) in words: "must settle within 120 days of applying". */
export function settleText(settle) {
  if (settle.days && settle.by) {
    return t("must settle within {days} days of applying and by {date}", { days: settle.days, date: settle.by });
  }
  if (settle.days) return t("must settle within {days} days of applying", { days: settle.days });
  if (settle.by) return t("must settle by {date}", { date: settle.by });
  return `${t("must settle")} `;
}

/** The last day a tier can be had ("2027-02-28"): to apply, or to settle by when that is sooner. Null for no end. */
export const tierEnds = (tier) => [tier.until, tier.settle?.by].filter(Boolean).sort()[0] ?? null;

/** True once a tier can no longer be had: applications have closed, or its settle-by date has gone. */
export const tierClosed = (tier, today) => Boolean(today && tierEnds(tier) && parseDate(tierEnds(tier)) < dayOf(today));

/**
 * The tier of a product's cashback offer that a loan ({balance, lvr}) gets, or null: the
 * largest one it fits by size and LVR, for the `channel` it would be lodged through (see
 * cashbackAmount). An unknown LVR passes every LVR limit. With `today`, tiers whose offer has
 * closed are left out. With `settleOn` (a day number: when the move would settle, for a loan
 * that waits for its fixed term to end), so are tiers that have to settle sooner. Null too
 * when the offer has no tiers or there is no loan to place.
 */
export function cashbackTier(offer, channel = "direct", loan = null, today = null, settleOn = null) {
  if (!offer?.tiers || !loan || !(loan.balance > 0)) return null;
  const lvrKnown = loan.lvr != null && !Number.isNaN(loan.lvr);
  let best = null;
  for (const tier of offer.tiers) {
    if (channel === "broker" && tier.direct) continue;
    if (tier.minLoan != null && loan.balance < tier.minLoan) continue;
    if (tier.maxLoan != null && loan.balance > tier.maxLoan) continue;
    if (tier.maxLvr != null && lvrKnown && loan.lvr > tier.maxLvr) continue;
    if (tierClosed(tier, today)) continue;
    if (settleOn != null && lastSettlement(tier) != null && lastSettlement(tier) < settleOn) continue;
    if (!best || tier.amount > best.amount) best = tier;
  }
  return best;
}

/**
 * A tier's `repay` ({months, share?}) in words: "50% repayable if the loan closes within 12
 * months". With no share in the bank's wording, all of it is taken to be at stake.
 */
export function repayText(repay) {
  const months = repay.months;
  if (repay.share != null && repay.share < 1) {
    const share = Math.round(repay.share * 100);
    return months === 1
      ? t("{share}% repayable if the loan closes within {months} month", { share, months })
      : t("{share}% repayable if the loan closes within {months} months", { share, months });
  }
  return months === 1
    ? t("repayable if the loan closes within {months} month", { months })
    : t("repayable if the loan closes within {months} months", { months });
}

/**
 * Dollars of a product's cashback offer to count. `channel` is how the loan would be lodged:
 *  "direct": the borrower applies to the bank, so every offer is open to them;
 *  "broker": only offers whose conditions do not limit them to direct or online applications.
 * With a `loan` and the offer's `tiers`, the answer is the tier the loan gets (cashbackTier),
 * and nothing when it gets none. Without tiers (data built before they were read) or without
 * a loan, it is the low end of the offer, because which tier applies cannot be told.
 */
export function cashbackAmount(offer, channel = "direct", loan = null, today = null, settleOn = null) {
  if (!offer) return 0;
  if (offer.tiers && loan && loan.balance > 0) return cashbackTier(offer, channel, loan, today, settleOn)?.amount ?? 0;
  if (channel === "broker" && "open" in offer) return offer.open?.min ?? 0;
  return offer.min;
}

export function checkLoan(
  rows,
  loan,
  {
    limit = 10, panel = null, fees = null, switchCost = 0, cashback = null, cashbackChannel = "direct", breakCost = 0,
    today = new Date(), settleOn = null, stayMonths = null,
  } = {},
) {
  // `settleOn` is the day the move would settle when that is not now (see cashbackTier).
  // `stayMonths` is how long the loan is expected to stay with a new lender, when that is
  // known: a cashback repayable on leaving sooner is counted without the part that goes back.
  // `fees` is the data's fee map; `loan.annualFee` is what the loan costs to keep today.
  // `cashback` is the data's cashback map when offers are to be counted (see cashbackAmount).
  const offer = (row) => {
    const gross = savings(loan, row.rate);
    // A sister brand of the current lender: a full refinance, but not an external one.
    const group = row.brand !== loan.lender && sameGroup(row.brand, loan.lender) ? lenderGroup(row.brand) : null;
    const moving = row.brand !== loan.lender && !group;
    const due = moving ? cashbackAmount(cashback?.[feeKey(row)], cashbackChannel, loan, today, settleOn) : 0;
    // What the cashback's conditions take back if the loan leaves early, or null.
    const repay = due > 0 ? (cashbackTier(cashback[feeKey(row)], cashbackChannel, loan, today, settleOn)?.repay ?? null) : null;
    // Dollars of it left out: the loan is expected to leave inside the lender's period.
    const repaid = repay && stayMonths != null && stayMonths < repay.months ? due * (repay.share ?? 1) : 0;
    const net = netSavings(gross.monthly, fees?.[feeKey(row)] ?? null, {
      switchCost,
      currentAnnualFee: loan.annualFee || 0,
      sameLender: row.brand === loan.lender,
      cashback: due - repaid,
      breakCost,
    });
    return { row, ...gross, net, repay, repaid, group };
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

/** "Owner Occupied", "Investment - Residential", "Non owner occupied" -> "OO" | "INV" | null. */
export function readPurpose(text) {
  const s = squash(text);
  if (PURPOSES[s]) return PURPOSES[s];
  if (/\binvest|\bnon owner|\bnot owner|\brental\b/.test(s)) return "INV";
  if (/\bowner|\boccup|\bppor\b|\bppr\b|\bo o\b/.test(s)) return "OO";
  return null;
}

/** "P&I", "Principal & Interest", "Interest Only (5 yrs)" -> "PI" | "IO" | null. */
export function readRepayment(text) {
  const s = squash(text);
  if (REPAYMENTS[s]) return REPAYMENTS[s];
  if (/\binterest only\b|\bint only\b|\bio\b|\bi o\b/.test(s)) return "IO";
  if (/\bprincipal\b|\bp i\b|\bpi\b|\bp and i\b/.test(s)) return "PI";
  return null;
}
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

/** CSV text -> the lines of the file, each an array of fields. Handles quoted fields. */
function csvLines(text) {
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
  return records;
}

// "Years Left", "LVR %" -> "years_left", "lvr"
const headerName = (h) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** The column names of a CSV file, as parseCsv keys its records; a file with no line has none. */
export function csvHeader(text) {
  return (csvLines(text)[0] ?? []).map(headerName);
}

/** CSV text -> array of objects keyed by lower-case header. Handles quoted fields. */
export function parseCsv(text) {
  const records = csvLines(text);
  if (!records.length) return [];
  const header = records[0].map(headerName);
  return records.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

/** One cell of a CSV file: quoted when it must be, and never read as a formula. */
export function csvCell(v) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v); // -350 is a number, not a formula
  const s = String(v ?? "");
  // Leading = + - @ would run as a formula when the CSV is opened in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const num = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(n) ? n : NaN;
};

const DAY_MS = 86400000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad2 = (n) => String(n).padStart(2, "0");

/**
 * A date as typed in a spreadsheet: "2027-03-31", or day first, "31/03/2027" or "31-3-27".
 * Returns a day number (days since 1970-01-01) or null. Dates are whole days, so no time zones.
 */
export function parseDate(text) {
  // An export's time of day is dropped: "2027-03-31T00:00:00", "31/03/2027 12:00 AM".
  const s = String(text ?? "").trim().replace(/[T\s]+\d{1,2}:\d{2}.*$/, "");
  const year = (t) => (t.length === 2 ? 2000 + +t : +t);
  let y, m, d;
  let hit;
  if ((hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) [y, m, d] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) [d, m, y] = [+hit[1], +hit[2], year(hit[3])];
  else if ((hit = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-](\d{2}|\d{4})$/.exec(s))) {
    // "31 Mar 2027", "31-March-27"
    m = MONTHS.indexOf(hit[2].slice(0, 3).toLowerCase()) + 1;
    if (!m) return null;
    [d, y] = [+hit[1], year(hit[3])];
  } else return null;
  const time = Date.UTC(y, m - 1, d);
  const back = new Date(time);
  // Date.UTC rolls 31/02 over into March, and 03/31 (month first) into the wrong year: reject both.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return time / DAY_MS;
}

/** The day number of a Date, by the calendar where the page is open. */
export const dayOf = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;

/** Day number -> "2027-03-31". */
export function isoDay(day) {
  const date = new Date(day * DAY_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Whole months from one day number to a later one: 31 Jan to 28 Feb is 0, to 1 Mar is 1. */
export function monthsBetween(from, to) {
  const a = new Date(from * DAY_MS);
  const b = new Date(to * DAY_MS);
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  return b.getUTCDate() < a.getUTCDate() ? months - 1 : months;
}

const DAYS_PER_MONTH = 365.25 / 12;
const dollars = (n) => `$${Math.round(n).toLocaleString("en-AU")}`;

/**
 * Rough cost of ending a fixed loan `monthsLeft` months early, or null when the lender
 * publishes no fixed rate to compare with.
 *
 * The rule of thumb lenders describe: (the loan's fixed rate - the rate the lender offers
 * today for the time left) x balance x years left, and nothing when today's rate is higher.
 * Today's rate is the lender's cheapest published fixed rate for this kind of loan at the term
 * nearest the time left; between two terms the lower rate is used, which gives the higher
 * cost. A lender's own figure works from its wholesale funding rates on the day the loan was
 * fixed and today, so this is a guide to whether a quote is worth asking for, not the quote.
 * Returns {cost, rate, fixedMonths}.
 */
export function estimateBreakCost(rows, loan, monthsLeft) {
  if (!loan.lender || !(monthsLeft > 0)) return null;
  const profile = { ...loan, type: "FIXED", offset: false };
  let ref = null;
  for (const row of rows) {
    if (row.brand !== loan.lender || row.type !== "FIXED" || !row.fixedMonths) continue;
    profile.fixedMonths = row.fixedMonths;
    if (!matches(row, profile)) continue;
    const distance = Math.abs(row.fixedMonths - monthsLeft);
    if (!ref || distance < ref.distance || (distance === ref.distance && row.rate < ref.row.rate)) ref = { row, distance };
  }
  if (!ref) return null;
  const cost = (Math.max(0, loan.rate - ref.row.rate) / 100) * loan.balance * (monthsLeft / 12);
  return { cost, rate: ref.row.rate, fixedMonths: ref.row.fixedMonths };
}

// The schedule every Australian comparison rate is worked out on.
const COMPARISON_LOAN = 150000;
const COMPARISON_MONTHS = 300;
/** What $1 a month for `n` months is worth today at a monthly rate of `i`. */
const annuity = (i, n) => (i === 0 ? n : (1 - Math.pow(1 + i, -n)) / i);

/** The value in [lo, hi] where the rising function `f` reaches `goal`, or null if it never does. */
function solve(f, goal, lo, hi) {
  if (f(lo) > goal || f(hi) < goal) return null;
  for (let step = 0; step < 50; step++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < goal) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The comparison rate (%) of a loan fixed at `fixedRate` for `fixedMonths` that then rolls to
 * `revertRate`: $150,000 over 25 years with the lender's set-up and yearly fees, as one rate.
 */
export function comparisonRate(fixedRate, revertRate, fixedMonths, { upfront = 0, annual = 0 } = {}) {
  const [r1, r2] = [fixedRate / 1200, revertRate / 1200];
  const months = Math.min(fixedMonths, COMPARISON_MONTHS - 1);
  const rest = COMPARISON_MONTHS - months;
  const fixedPayment = COMPARISON_LOAN / annuity(r1, COMPARISON_MONTHS);
  const balance = fixedPayment * annuity(r1, rest); // what the payments still to come are worth
  const laterPayment = balance / annuity(r2, rest);
  const fee = annual / 12;
  // Falls as the rate rises, so solve on its negative.
  const worth = (i) => (fixedPayment + fee) * annuity(i, months) + (laterPayment + fee) * annuity(i, rest) * Math.pow(1 + i, -months);
  const monthly = solve((i) => -worth(i), -(COMPARISON_LOAN - upfront), 0, 0.03);
  return monthly == null ? null : monthly * 1200;
}

const impliedCache = new WeakMap();

/**
 * The rate a fixed-rate row rolls to when its term ends, read back out of its comparison
 * rate: the one revert rate that makes the fixed rate, the term and the fees add up to the
 * comparison rate the lender publishes. `fees` is that product's entry in the data's fee map.
 * Null when the row has no comparison rate or nothing sensible comes out.
 */
export function impliedRevertRate(row, fees = null) {
  if (row.type !== "FIXED" || !row.fixedMonths || !row.comparisonRate) return null;
  const cached = impliedCache.get(row);
  if (cached && cached.fees === fees) return cached.rate;
  const costs = { upfront: fees?.upfront ?? 0, annual: fees?.annual ?? 0 };
  const found = solve((revert) => comparisonRate(row.rate, revert, row.fixedMonths, costs) ?? Infinity, row.comparisonRate, 1, 20);
  const rate = found == null ? null : Math.round(found * 100) / 100;
  impliedCache.set(row, { fees, rate });
  return rate;
}

/**
 * The rate a loan is likely to roll to at the end of its fixed term if nothing is done:
 * {low, high, count} over the lender's fixed products for this kind of loan, or null.
 * Lenders rarely publish the revert rate, but it is inside every fixed product's comparison
 * rate (see impliedRevertRate). Products differ (a package, a basic loan), hence the range.
 */
export function estimateRevertRate(rows, loan, fees = null) {
  if (!loan.lender) return null;
  const profile = { ...loan, type: "FIXED", offset: false };
  const found = [];
  for (const row of rows) {
    if (row.brand !== loan.lender || row.type !== "FIXED") continue;
    profile.fixedMonths = row.fixedMonths;
    if (!matches(row, profile)) continue;
    const rate = impliedRevertRate(row, fees?.[feeKey(row)] ?? null);
    // Outside this the comparison rate or the fees were published wrongly.
    if (rate != null && rate >= 3 && rate <= 15) found.push(rate);
  }
  if (!found.length) return null;
  return { low: Math.min(...found), high: Math.max(...found), count: found.length };
}

const REFERENCE_WORDS = /\b(?:svr|reference|standard variable|index|base)\b/;
const BELOW_WORDS = /\bless\b|\bminus\b|\bbelow\b|\boff\b|\bunder\b|\bdiscount|[-−–]/;
const ABOVE_WORDS = /\bplus\b|\babove\b|\bover\b|\bloading\b|\+/;

// A lone figure this big is the rate, not a margin: "7.49% p.a. - variable".
const MARGIN_BELOW = 5;

/**
 * A contract's revert rate as it is written. Contracts give it as a figure or as the lender's
 * reference rate less a margin:
 *  {rate}                     "7.49", "7.49% p.a."
 *  {rate, reference, margin}  "8.77% less 1.20%", "SVR 8.77 - 1.2", "1.20% off the SVR of 8.77%",
 *                             or a margin alone when `reference` (the reference rate) is given
 *  {rate, margin}             "7.57 (SVR less 1.20)": the figure is taken, the margin is a remark
 *  {margin}                   "SVR less 1.20%" with no reference rate to take it from
 *  null                       blank, or not readable as any of these.
 * `margin` is points below the reference rate, negative for a loading above it.
 */
export function readRevert(text, reference = null) {
  const s = String(text ?? "").toLowerCase().replace(/\bp\.?\s?a\b\.?|per annum|,/g, " ").trim();
  const figures = [...s.matchAll(/\d+(?:\.\d+)?/g)].map((m) => ({ value: parseFloat(m[0]), at: m.index }));
  if (!figures.length || figures.length > 2) return null;
  const below = s.search(BELOW_WORDS);
  const above = s.search(ABOVE_WORDS);
  if (below >= 0 && above >= 0) return null;
  const sign = below >= 0 ? below : above;
  const cents = (n) => Math.round(n * 100) / 100;
  if (sign < 0) return figures.length === 1 ? { rate: figures[0].value } : null;
  const way = below >= 0 ? 1 : -1;
  if (figures.length === 1) {
    if (figures[0].value >= MARGIN_BELOW) return { rate: figures[0].value };
    const margin = way * figures[0].value;
    return reference > 0 ? { rate: cents(reference - margin), reference, margin } : { margin };
  }
  const [first, second] = figures;
  // "7.57 (SVR less 1.20)": the reference is named after the first figure, so that figure is the rate.
  const named = s.slice(first.at, sign).search(REFERENCE_WORDS);
  if (named >= 0 && sign < second.at) return { rate: first.value, margin: way * second.value };
  const [high, low] = first.value >= second.value ? [first.value, second.value] : [second.value, first.value];
  return { rate: cents(high - way * low), reference: high, margin: way * low };
}

/**
 * The kinds of loan a lender sets a reference rate for, as keys of a table entry, with labels.
 * The labels are English: pass one through t() where it is shown.
 */
export const REFERENCE_KINDS = [
  ["OO_PI", N_("Owner occ. P&I")],
  ["OO_IO", N_("Owner occ. IO")],
  ["INV_PI", N_("Investment P&I")],
  ["INV_IO", N_("Investment IO")],
];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const referenceRate = (v) => typeof v === "number" && v >= MIN_RATE_PCT && v < 20;

const hasRate = (entry) => REFERENCE_KINDS.some(([kind]) => referenceRate(entry?.[kind]));

// One line of a table: its rates, the day it was entered, where it came from. Null with no rate.
function cleanEntry(entry) {
  const kept = {};
  for (const [kind] of REFERENCE_KINDS) if (referenceRate(entry?.[kind])) kept[kind] = entry[kind];
  if (!Object.keys(kept).length) return null;
  kept.updated = typeof entry.updated === "string" && ISO_DAY.test(entry.updated) && parseDate(entry.updated) != null ? entry.updated : null;
  if (typeof entry.source === "string" && /^https?:\/\//.test(entry.source)) kept.source = entry.source;
  return kept;
}

/**
 * A table of reference rates with everything unusable dropped: rates that are not
 * percentages, lenders left with no rate, dates that are not "YYYY-MM-DD" (kept as null).
 * The shape is {brand: {OO_PI?, OO_IO?, INV_PI?, INV_IO?, updated, source?, products?}}; it
 * is what the browser stores and what the lines of site/data/reference-rates.csv are read
 * into. The rates on the entry itself are the lender's standard reference rates. `products`
 * holds the ones it sets for particular products, by name, each an entry of its own:
 * {"Flexi First": {OO_PI: 8.68, updated: "2026-12-15"}}. A lender with only those has
 * `updated: null` and no rate of its own.
 */
export function cleanReferences(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [brand, entry] of Object.entries(value)) {
    const products = {};
    const named = entry?.products && typeof entry.products === "object" && !Array.isArray(entry.products) ? entry.products : {};
    for (const [name, sub] of Object.entries(named)) {
      const kept = cleanEntry(sub);
      if (kept && name.trim()) products[name.trim()] = kept;
    }
    const standard = cleanEntry(entry);
    if (!standard && !Object.keys(products).length) continue;
    out[brand] = { ...(standard ?? { updated: null }), ...(Object.keys(products).length ? { products } : {}) };
  }
  return out;
}

/**
 * The lines of a table, as it is shown and written out: [{brand, product, entry}], a
 * lender's standard rates first (`product` null) and then its products by name. `brands`
 * gives the lenders and their order; by default all of them, by name.
 */
export function referenceRows(table, brands = Object.keys(table ?? {}).sort((a, b) => a.localeCompare(b))) {
  return brands.flatMap((brand) => {
    const entry = table?.[brand];
    const products = entry?.products ?? {};
    return [
      ...(hasRate(entry) ? [{ brand, product: null, entry }] : []),
      ...Object.keys(products)
        .sort((a, b) => a.localeCompare(b))
        .map((product) => ({ brand, product, entry: products[product] })),
    ];
  });
}

const nameWords = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The product, out of `names`, that a piece of text names ("Flexi First rate less 0.80%"
 * names "Flexi First"): whole words, any case, the longest name when several fit. Null
 * when it names none.
 */
export function namedProduct(text, names) {
  const hay = ` ${nameWords(text)} `;
  const fits = [...new Set(names)].filter((name) => nameWords(name) && hay.includes(` ${nameWords(name)} `));
  return fits.sort((a, b) => nameWords(b).length - nameWords(a).length)[0] ?? null;
}

// `text` with a product's name put as "reference": "Simplicity PLUS less 0.50" is then not
// read as a loading, and "7.57 (Flexi First less 1.20)" still names a reference rate.
function withoutName(text, name) {
  const words = nameWords(name).split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return String(text ?? "").replace(new RegExp(`(^|[^a-z0-9])${words.join("[^a-z0-9]+")}(?![a-z0-9])`, "i"), "$1 reference ");
}

// The columns of a reference rates CSV, with the headers each may go by (as parseCsv spells
// them: "Owner occ. P&I" is "owner_occ_p_i"). The first of each is what referencesToCsv writes.
const REFERENCE_COLUMNS = {
  lender: ["lender", "bank", "brand", "lender_name"],
  product: ["product", "product_name", "loan_product", "rate_name", "reference_rate_name"],
  OO_PI: ["oo_pi", "owner_occ_p_i", "owner_occ_pi", "owner_occupied_p_i", "owner_occupied_pi"],
  OO_IO: ["oo_io", "owner_occ_io", "owner_occupied_io"],
  INV_PI: ["inv_pi", "investment_p_i", "investment_pi", "investor_p_i", "investor_pi"],
  INV_IO: ["inv_io", "investment_io", "investor_io"],
  updated: ["updated", "entered", "date", "as_at", "checked"],
  source: ["source", "link", "url"],
};

/**
 * A table as a CSV file, for a spreadsheet: the columns are lender, product, OO_PI, OO_IO,
 * INV_PI, INV_IO, updated and source. A lender's standard rates are on a line with no
 * product, and each of its products on a line of its own. importReferences reads it back on
 * another computer, and it can be put in the repository as site/data/reference-rates.csv.
 */
export function referencesToCsv(table) {
  const kinds = REFERENCE_KINDS.map(([kind]) => kind);
  const lines = [["lender", "product", ...kinds, "updated", "source"].join(",")];
  for (const { brand, product, entry } of referenceRows(cleanReferences(table))) {
    lines.push([brand, product ?? "", ...kinds.map((kind) => entry[kind] ?? ""), entry.updated ?? "", entry.source ?? ""].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The lenders of a reference rates CSV, in the shape cleanReferences takes; null when the
 * text has no lender column or no rate column, so is not such a file. Rates may carry a
 * "%" and dates may be day first, as a spreadsheet writes them ("15/12/2026"); a date that
 * cannot be read is left out, and the entry then counts as undated. A lender on several
 * lines (one a kind of loan, say) is put together. A line with something in the product
 * column is that product's, under the lender's `products`.
 */
function referencesFromCsv(text) {
  const records = parseCsv(text);
  if (!records.length) return null;
  const column = Object.fromEntries(
    Object.entries(REFERENCE_COLUMNS).map(([field, names]) => [field, names.find((name) => name in records[0])]),
  );
  const kinds = REFERENCE_KINDS.map(([kind]) => kind).filter((kind) => column[kind]);
  if (!column.lender || !kinds.length) return null;
  const lenders = {};
  for (const rec of records) {
    const name = rec[column.lender];
    if (!name) continue;
    const lender = (lenders[name] ??= {});
    const product = column.product ? rec[column.product] : "";
    const entry = product ? ((lender.products ??= {})[product] ??= {}) : lender;
    for (const kind of kinds) {
      const rate = num(rec[column[kind]]);
      if (Number.isFinite(rate)) entry[kind] = rate;
    }
    const day = column.updated ? parseDate(rec[column.updated]) : null;
    if (day != null) entry.updated = isoDay(day);
    if (column.source && rec[column.source]) entry.source = rec[column.source];
  }
  return lenders;
}

/**
 * What is wrong with a reference rates CSV kept by hand (site/data/reference-rates.csv), one
 * line each; empty when it is fine. A file with the header and no lender is fine. Stricter
 * than importReferences, which reads what it can: here every lender needs a rate and a date.
 */
export function referenceCsvProblems(text) {
  const header = csvHeader(text);
  const column = (field) => REFERENCE_COLUMNS[field].find((name) => header.includes(name));
  const kinds = REFERENCE_KINDS.map(([kind]) => kind).filter((kind) => column(kind));
  const problems = [];
  // Column names are what the file has to say, so they stay as they are in both languages.
  if (!column("lender")) problems.push(t("no {column} column", { column: '"lender"' }));
  if (!kinds.length) problems.push(t("no rate column (OO_PI, OO_IO, INV_PI, INV_IO)"));
  const known = new Set(Object.keys(REFERENCE_COLUMNS).map(column));
  for (const name of header) {
    if (!known.has(name)) problems.push(name ? t("unknown column {name}", { name }) : t("unknown column (blank)"));
  }
  if (problems.length) return problems;
  parseCsv(text).forEach((rec, i) => {
    const product = column("product") ? rec[column("product")] : "";
    const named = rec[column("lender")] || t("line {number}", { number: i + 2 });
    const lender = product ? t("{lender} ({product})", { lender: named, product }) : named;
    if (!rec[column("lender")]) problems.push(t("{lender}: no lender", { lender }));
    for (const kind of kinds) {
      const cell = rec[column(kind)];
      if (cell && !referenceRate(num(cell))) problems.push(t("{lender}: {kind} is not a percentage such as 8.77", { lender, kind }));
    }
    if (!kinds.some((kind) => rec[column(kind)])) problems.push(t("{lender}: no rate", { lender }));
    const day = column("updated") ? rec[column("updated")] : "";
    if (!day) problems.push(t("{lender}: no {column} date", { lender, column: '"updated"' }));
    else if (parseDate(day) == null) problems.push(t("{lender}: updated is not a date such as 2026-12-15", { lender }));
    const source = column("source") ? rec[column("source")] : "";
    if (source && !/^https?:\/\//.test(source)) problems.push(t("{lender}: source is not a web address", { lender }));
  });
  return problems;
}

/** Two entries of one lender as one: the line with the later `updated` day, the second when they are the same. */
function mergeEntries(first, second) {
  if (!first) return second;
  const later = (a, b) => (a && (a.updated ?? "") > (b.updated ?? "") ? a : b);
  const { products: before = {}, ...kept } = first;
  const { products: mine = {}, ...own } = second;
  const products = { ...before };
  for (const [product, sub] of Object.entries(mine)) products[product] = later(products[product], sub);
  const standard = !hasRate(own) ? kept : !hasRate(kept) ? own : later(kept, own);
  return { ...standard, ...(Object.keys(products).length ? { products } : {}) };
}

/**
 * The table that comes with the site: the text of site/data/reference-rates.csv, which may
 * be missing. A lender may be named as in a client book ("NAB"); a name that matches no
 * lender in `brandNames` is kept as typed. A lender written under two names takes, for its
 * standard rates and for each product, the line with the later `updated` day, the lower one
 * in the file when they are the same.
 */
export function sharedReferences(csvText, brandNames) {
  const out = {};
  const typed = cleanReferences(typeof csvText === "string" ? referencesFromCsv(csvText) : null);
  for (const [name, entry] of Object.entries(typed)) {
    const brand = brandNames.includes(name) ? name : resolveLender(name, brandNames) || name;
    out[brand] = mergeEntries(out[brand], entry);
  }
  return out;
}

/**
 * Read a file of reference rates: a CSV with a lender column and at least one rate column,
 * as referencesToCsv writes it or as a spreadsheet saves it (see referencesFromCsv).
 * Returns {table, unknown, dropped}: lender names are resolved as they would be in a book
 * ("NAB", "Commonwealth Bank"), names that match no lender in `brandNames` go to `unknown`,
 * and entries with no usable rate to `dropped`. Throws a SyntaxError on any other text.
 */
export function importReferences(text, brandNames) {
  const lenders = referencesFromCsv(text);
  if (!lenders) throw new SyntaxError("not a reference rates CSV");
  const cleaned = cleanReferences(lenders);
  const table = {};
  const unknown = [];
  for (const [name, entry] of Object.entries(cleaned)) {
    const brand = brandNames.includes(name) ? name : resolveLender(name, brandNames);
    if (brand) table[brand] = mergeEntries(table[brand], entry);
    else unknown.push(name);
  }
  const dropped = Object.keys(lenders).filter((name) => !(name in cleaned));
  return { table, unknown, dropped };
}

/**
 * Days after which a reference rate in a table is worth another look. The Reserve Bank's
 * board meets about every six weeks, so past this at least one rate decision has gone by.
 */
export const REFERENCE_STALE_DAYS = 60;

/** Whole days since a table entry's `updated` day ("2026-12-15"), or null when it has none. */
export function referenceAge(updated, today = new Date()) {
  const day = typeof updated === "string" ? parseDate(updated) : null;
  return day == null ? null : dayOf(today) - day;
}

/** What to say about a table entry that should be checked again; "" for a fresh one. */
export function staleText(updated, today = new Date(), limit = REFERENCE_STALE_DAYS) {
  const age = referenceAge(updated, today);
  if (age == null) return t("no date: check it is current");
  return age > limit ? t("{age} days old: check it is current", { age }) : "";
}

/**
 * What the data says a lender did to its variable rates after a table entry was made.
 * `moves` is rates.json's {brand: [{on, since, OO_PI?, OO_IO?, INV_PI?, INV_IO?}]}: each
 * build records a lender whose variable rates all moved by the same amount since the
 * build before, which is the sign of a reference rate change (the reference rate itself is
 * not in the data). Returns {change, on, count} for the moves of `kind` ("OO_PI") recorded
 * after `updated`: the net change in percentage points, the day of the last build that saw
 * one, and how many there were. Null when there is none, or the entry has no date.
 */
export function movesSince(moves, brand, kind, updated) {
  const day = typeof updated === "string" ? parseDate(updated) : null;
  const list = Array.isArray(moves?.[brand]) ? moves[brand] : [];
  if (day == null) return null;
  const later = list.filter((m) => typeof m?.[kind] === "number" && m[kind] !== 0 && typeof m.on === "string" && parseDate(m.on) > day);
  if (!later.length) return null;
  const change = Math.round(later.reduce((sum, m) => sum + m[kind], 0) * 100) / 100;
  return { change, on: later.map((m) => m.on).sort().at(-1), count: later.length };
}

/** "variable rates fell 0.25 by 2026-12-22" for a movesSince result. The data is fetched every few days, hence "by". */
export function movedText(moved) {
  if (!moved.change) return t("variable rates moved, last by {on}", { on: moved.on });
  const change = Math.abs(moved.change).toFixed(2);
  return moved.change < 0
    ? t("variable rates fell {change} by {on}", { change, on: moved.on })
    : t("variable rates rose {change} by {on}", { change, on: moved.on });
}

/**
 * The kinds of loan in a table entry whose lender moved its variable rates after the entry
 * was made: [{kind, change, on, count}], in REFERENCE_KINDS order; empty when none did.
 */
export function entryMoves(moves, brand, entry) {
  return REFERENCE_KINDS.flatMap(([kind]) => {
    const moved = referenceRate(entry?.[kind]) ? movesSince(moves, brand, kind, entry.updated) : null;
    return moved ? [{ kind, ...moved }] : [];
  });
}

/**
 * The links site/data/notify.json may hold, and what each is called on the page. The names
 * are English: pass one through t() where it is shown.
 */
export const NOTIFY_LINKS = [
  ["subscribe", N_("by email")],
  ["chat", N_("in the chat channel")],
  ["issues", N_("on GitHub")],
  ["unsubscribe", N_("leave the email list")],
];

/**
 * The usable links of a notify.json, where people sign up to be told about moves: https
 * pages, and for "unsubscribe" a mailto: address too. Anything else is left out.
 */
export function notifyLinks(value) {
  const out = {};
  for (const [name] of NOTIFY_LINKS) {
    const link = value?.[name];
    if (typeof link !== "string" || /[\s<>"]/.test(link)) continue;
    if (/^https:\/\/[^/]+/.test(link) || (name === "unsubscribe" && /^mailto:[^@?]+@[^@?]+/.test(link))) out[name] = link;
  }
  return out;
}

/**
 * The entries of a table made before a recorded move of their lender's variable rates,
 * by lender name: [{brand, product?, updated, source?, kinds: [{kind, rate, change, on,
 * count}]}], `rate` being the rate entered and `product` there for a product's line. For the
 * shared table this is what the notification lists (tools/shared-to-check.mjs).
 */
export function sharedToCheck(moves, table) {
  return referenceRows(table).flatMap(({ brand, product, entry }) => {
    const kinds = entryMoves(moves, brand, entry).map((moved) => ({ ...moved, rate: entry[moved.kind] }));
    const head = { brand, ...(product ? { product } : {}), updated: entry.updated, ...(entry.source ? { source: entry.source } : {}) };
    return kinds.length ? [{ ...head, kinds }] : [];
  });
}

/**
 * The moves recorded in the last `days` days, newest first, then by lender:
 * [{brand, on, since, kinds: {OO_PI: -0.25, ...}}]. The lenders whose reference rates are
 * worth looking up again, whether or not a table has them.
 */
export function recentMoves(moves, today = new Date(), days = 90) {
  const now = dayOf(today);
  const out = [];
  for (const [brand, list] of Object.entries(moves && typeof moves === "object" ? moves : {})) {
    for (const m of Array.isArray(list) ? list : []) {
      const on = typeof m?.on === "string" ? parseDate(m.on) : null;
      if (on == null || now - on > days || on > now) continue;
      const kinds = Object.fromEntries(REFERENCE_KINDS.flatMap(([kind]) => (typeof m[kind] === "number" && m[kind] !== 0 ? [[kind, m[kind]]] : [])));
      if (Object.keys(kinds).length) out.push({ brand, on: m.on, since: typeof m.since === "string" ? m.since : null, kinds });
    }
  }
  return out.sort((a, b) => b.on.localeCompare(a.on) || a.brand.localeCompare(b.brand));
}

/**
 * A lender's reference rate for a loan: {rate, updated}, or null. It is looked up in the
 * user's own table first, then in `shared`, the table kept in the repository (the result
 * then has `shared: true`). Lenders do not publish these in the data. Each kind of loan has
 * its own reference rate, so one kind never stands in for another.
 *
 * `product` names one of the lender's products ("Flexi First"). When either table has it,
 * only that product's rates are used and the result carries `product`: the standard rate
 * does not stand in for a product's. A name neither table has is ignored.
 */
export function referenceFor(references, loan, shared = null, product = null) {
  if (!loan?.lender) return null;
  const kind = `${loan.purpose}_${loan.repayment}`;
  const read = (entry, extra) => (referenceRate(entry?.[kind]) ? { rate: entry[kind], updated: entry.updated ?? null, ...extra } : null);
  if (product) {
    const named = (table) => {
      const products = table?.[loan.lender]?.products ?? {};
      const name = Object.keys(products).find((key) => nameWords(key) === nameWords(product));
      return name ? { name, entry: products[name] } : null;
    };
    const own = named(references);
    const kept = named(shared);
    if (own || kept) {
      return (
        (own && read(own.entry, { product: own.name })) ?? (kept && read(kept.entry, { shared: true, product: kept.name })) ?? null
      );
    }
  }
  return read(references?.[loan.lender], {}) ?? read(shared?.[loan.lender], { shared: true });
}

/**
 * readRevert for a loan. A margin with no reference rate beside it ("SVR less 1.20%") takes
 * the lender's from `references` or `shared` (see referenceFor); the result then carries
 * `listed`, the day that rate was entered (or true when the entry has no date), and
 * `shared: true` when it came from the shared table.
 *
 * When the text, or `product` (the book's product column), names one of the lender's
 * products in a table ("Flexi First less 0.80%"), that product's reference rate is the one
 * taken and the result carries `product`.
 */
export function contractRevert(text, { reference = null, loan = null, references = null, shared = null, product = null } = {}) {
  const names = [references, shared].flatMap((table) => Object.keys(table?.[loan?.lender]?.products ?? {}));
  const name = namedProduct(`${product ?? ""} ${text ?? ""}`, names);
  const plain = name ? withoutName(text, name) : text;
  const revert = readRevert(plain, reference);
  if (!revert || revert.rate != null || reference != null) return revert;
  const listed = referenceFor(references, loan, shared, name);
  if (!listed) return revert;
  return {
    ...readRevert(plain, listed.rate),
    listed: listed.updated ?? true,
    ...(listed.shared ? { shared: true } : {}),
    ...(listed.product ? { product: listed.product } : {}),
  };
}

/** "8.77% less 1.20" for a reference rate and a margin below it; "plus" for a loading. */
export const marginText = (reference, margin) =>
  margin >= 0
    ? t("{reference}% less {margin}", { reference: reference.toFixed(2), margin: Math.abs(margin).toFixed(2) })
    : t("{reference}% plus {margin}", { reference: reference.toFixed(2), margin: Math.abs(margin).toFixed(2) });

/**
 * The rate a fixed loan rolls to: the one in the client's contract when the loan carries it
 * (`loan.revertRate`, from the lender's letter or the loan contract), else the estimate.
 * Same shape as estimateRevertRate, with `contract: true` and no range when it is the
 * client's own figure, plus `reference` and `margin` when the contract gave it that way and
 * `listed` when the reference rate came from a table (`shared` too when it was the shared one).
 * A contract rate needs no lender in the data.
 */
export function rollRate(rows, loan, fees = null) {
  if (loan.revertRate > 0) {
    const basis = loan.revertReference != null ? { reference: loan.revertReference, margin: loan.revertMargin } : {};
    const listed = loan.revertListed
      ? { listed: loan.revertListed, ...(loan.revertShared ? { shared: true } : {}), ...(loan.revertProduct ? { product: loan.revertProduct } : {}) }
      : {};
    return { low: loan.revertRate, high: loan.revertRate, count: 0, contract: true, ...basis, ...listed };
  }
  return estimateRevertRate(rows, loan, fees);
}

/** 24 -> "2-year", 18 -> "18-month". */
export const termLabel = (months) =>
  months % 12 === 0 ? t("{years}-year", { years: months / 12 }) : t("{months}-month", { months });

/**
 * An offer from checkLoan, priced for leaving a fixed loan with `monthsLeft` to run.
 * After the term the loan could move for free, so only the months left count as saving:
 * `net.firstYear` covers at most those months, and `termNet` is what is left by the end of
 * the term after every cost (the break cost is already in `net.upfront`).
 */
export function overFixedTerm(offer, monthsLeft) {
  const net = offer.net;
  const left = (months) => net.netMonthly * months - net.upfront + net.cashback;
  return { ...offer, termNet: left(monthsLeft), net: { ...net, firstYear: left(Math.min(12, monthsLeft)) } };
}

/**
 * checkLoan for a loan on a fixed rate with `daysLeft` days (more than 0) of the term to run:
 * what leaving today would cost and earn. Returns checkLoan's {offers, best, atLender}, each
 * offer priced by overFixedTerm with the estimated break cost counted, plus
 *  monthsLeft,
 *  breaking: estimateBreakCost's result, or null (then no break cost is counted),
 *  revert:   rollRate's result (the contract rate, or the estimate), or null.
 */
export function checkFixedLoan(rows, loan, daysLeft, options = {}) {
  const monthsLeft = daysLeft / DAYS_PER_MONTH;
  const breaking = estimateBreakCost(rows, loan, monthsLeft);
  const checked = checkLoan(rows, loan, { ...options, breakCost: breaking?.cost ?? 0 });
  const priced = (offer) => (offer ? overFixedTerm(offer, monthsLeft) : null);
  return {
    monthsLeft,
    breaking,
    revert: rollRate(rows, loan, options.fees ?? null),
    offers: checked.offers.map(priced),
    best: priced(checked.best),
    atLender: priced(checked.atLender),
  };
}

// "settled 3 months ago, inside the 24-month clawback window" for a loan settled `ago` months back.
const settledInWindow = (ago, months) =>
  ago < 1
    ? t("settled less than a month ago, inside the {months}-month clawback window", { months })
    : ago === 1
      ? t("settled 1 month ago, inside the {months}-month clawback window", { months })
      : t("settled {ago} months ago, inside the {months}-month clawback window", { ago, months });

/**
 * The columns a book can have, and the headers they go by in CRM and aggregator exports
 * (as parseCsv spells them: lower case, words joined by "_"). Earlier names win, so a file
 * with both "current_balance" and "loan_amount" reads the balance.
 * `need` marks what a scan cannot do without; `or` names columns that can stand in;
 * `fill` offers one value for every row when the file has no such column; `reads` tells
 * whether a value is one the field understands, for headers like "Loan Type" that hold the
 * purpose in one export and "Variable" or "Fixed" in the next.
 * `original` names the loan's whole term, not what is left of it: used only when the file has
 * no column for the time left.
 * `label` and the second of each `fill` pair are English: pass them through t() where shown.
 */
export const BOOK_FIELDS = [
  {
    key: "client", label: N_("Client"),
    names: ["client", "name", "client_name", "customer", "customer_name", "borrower", "borrower_name", "borrowers",
      "applicant", "applicant_name", "applicants", "primary_applicant", "contact", "contact_name", "full_name", "account_name"],
  },
  {
    key: "lender", label: N_("Lender"),
    names: ["lender", "lender_name", "current_lender", "bank", "funder", "institution", "financier"],
  },
  {
    key: "balance", label: N_("Balance"), need: true,
    names: ["balance", "loan_balance", "current_balance", "current_loan_balance", "outstanding_balance", "balance_outstanding",
      "outstanding", "principal_outstanding", "loan_amount", "current_loan_amount", "amount", "loan_limit", "limit", "principal"],
  },
  {
    key: "rate", label: N_("Interest rate (%)"), need: true,
    names: ["rate", "interest_rate", "current_rate", "current_interest_rate", "loan_rate", "actual_rate", "customer_rate",
      "effective_rate", "variable_rate", "int_rate"],
  },
  {
    key: "years_left", label: N_("Years left"), need: true, or: ["months_left", "loan_end"],
    names: ["years_left", "years", "remaining_term", "remaining_term_years", "remaining_term_yrs", "term_remaining", "remaining_years",
      "years_remaining", "loan_term_remaining"],
    original: ["term_years", "loan_term_years", "loan_term", "term"],
    fill: [["=25", N_("Assume 25 years for every loan")], ["=30", N_("Assume 30 years for every loan")]],
  },
  {
    key: "months_left", label: N_("Months left (if no years)"),
    names: ["months_left", "remaining_months", "months_remaining", "remaining_term_months", "term_remaining_months"],
    original: ["term_months", "loan_term_months"],
  },
  {
    key: "loan_end", label: N_("Loan end date (if no years)"),
    names: ["loan_end", "loan_end_date", "maturity_date", "loan_maturity_date", "maturity", "loan_expiry_date", "end_date", "expiry_date"],
  },
  {
    key: "lvr", label: N_("LVR (%)"), or: ["property_value"],
    names: ["lvr", "current_lvr", "loan_to_value", "loan_to_value_ratio", "ltv", "lvr_at_settlement", "original_lvr", "settlement_lvr"],
  },
  {
    key: "property_value", label: N_("Property value (if no LVR)"),
    names: ["property_value", "security_value", "valuation", "estimated_value", "current_value", "property_valuation",
      "security_valuation", "purchase_price"],
  },
  {
    key: "purpose", label: N_("Purpose"), need: true,
    names: ["purpose", "loan_purpose", "occupancy", "occupancy_type", "property_purpose", "primary_purpose", "property_use", "loan_type"],
    fill: [["=OO", N_("All owner occupied")], ["=INV", N_("All investment")]],
    reads: (value) => readPurpose(value) != null,
  },
  {
    key: "repayment", label: N_("Repayment type"), need: true,
    names: ["repayment", "repayment_type", "repayments", "repayment_method", "payment_type", "p_i_or_io", "pi_io", "interest_type"],
    fill: [["=PI", N_("All principal & interest")], ["=IO", N_("All interest only")]],
    reads: (value) => readRepayment(value) != null,
  },
  { key: "annual_fee", label: N_("Annual fee"), names: ["annual_fee", "package_fee", "annual_package_fee", "yearly_fee"] },
  { key: "offset", label: N_("Offset account"), names: ["offset", "offset_account", "has_offset", "offset_linked", "offset_facility"] },
  {
    key: "fixed_until", label: N_("Fixed rate ends"),
    names: ["fixed_until", "fixed_rate_expiry", "fixed_rate_expiry_date", "fixed_expiry", "fixed_expiry_date", "fixed_rate_end_date",
      "fixed_rate_end", "fixed_end_date", "fixed_term_end", "fixed_term_end_date", "fixed_term_expiry", "fixed_rate_maturity",
      "fixed_to", "rate_expiry", "rate_expiry_date"],
  },
  {
    key: "revert_rate", label: N_("Revert rate in the contract (%)"),
    names: ["revert_rate", "revert_to_rate", "reversion_rate", "rollover_rate", "roll_to_rate", "roll_off_rate", "rate_after_fixed",
      "rate_after_fixed_term", "variable_rate_after_fixed", "revert_variable_rate", "contract_revert_rate"],
  },
  {
    key: "reference_rate", label: N_("Lender's reference rate (%)"),
    names: ["reference_rate", "lender_reference_rate", "svr", "standard_variable_rate", "reference_variable_rate",
      "variable_reference_rate", "index_rate"],
  },
  {
    key: "product", label: N_("Loan product (for its reference rate)"),
    names: ["product", "loan_product", "product_name", "product_type", "loan_product_name"],
  },
  {
    key: "stay_months", label: N_("Expected stay (months)"),
    names: ["stay_months", "expected_stay", "expected_stay_months", "months_to_stay", "planned_stay", "planned_stay_months",
      "stay", "time_to_stay", "expected_months"],
  },
  {
    key: "settled", label: N_("Settlement date"),
    names: ["settled", "settlement_date", "settled_date", "date_settled", "settlement", "loan_settlement_date", "funded_date", "drawdown_date"],
  },
];

// The fields that say how long a loan has to run.
const TIME_LEFT = ["years_left", "months_left", "loan_end"];
// No home loan runs longer: a figure above this is a term in months.
const MAX_YEARS = 50;

/**
 * Which header of a file feeds each book field: {field: header | "=value" | ""}.
 * `saved` is what the user chose before for this layout; "" there means "leave this one out".
 * A header feeds one field only, and "=value" (from the field's `fill`) is used for every row.
 * Given the file's `records`, a field with `reads` only takes a column it can read a value of.
 */
export function mapColumns(headers, saved = {}, records = []) {
  const present = new Set(headers.filter(Boolean));
  const mapping = {};
  const taken = new Set();
  const usable = (field, choice) =>
    choice === "" || (choice?.startsWith("=") ? (field.fill ?? []).some(([v]) => v === choice) : present.has(choice));
  for (const field of BOOK_FIELDS) {
    if (!usable(field, saved[field.key])) continue;
    mapping[field.key] = saved[field.key];
    if (present.has(mapping[field.key])) taken.add(mapping[field.key]);
  }
  const chosen = new Set(Object.keys(mapping));
  for (const field of BOOK_FIELDS) {
    if (chosen.has(field.key)) continue;
    const readable = (name) => !field.reads || !records.length || records.some((rec) => field.reads(rec[name]));
    const hit = field.names.find((name) => present.has(name) && !taken.has(name) && readable(name));
    mapping[field.key] = hit ?? "";
    if (hit) taken.add(hit);
  }
  for (const field of BOOK_FIELDS) {
    if (!field.original || chosen.has(field.key) || TIME_LEFT.some((key) => mapping[key])) continue;
    const hit = field.original.find((name) => present.has(name) && !taken.has(name));
    if (!hit) continue;
    mapping[field.key] = hit;
    taken.add(hit);
  }
  return mapping;
}

/** Fields a scan needs that the mapping leaves empty, by label, in the language in use. */
export function missingColumns(mapping) {
  return BOOK_FIELDS.filter((f) => f.need && !mapping[f.key] && !(f.or ?? []).some((k) => mapping[k])).map((f) => t(f.label));
}

/**
 * Rows of a file, as parseCsv gives them, rewritten with the book's own column names.
 * Years left can come from months or from the loan's end date, and LVR from the property value.
 */
export function applyColumns(records, mapping, { today = new Date() } = {}) {
  const now = dayOf(today);
  return records.map((rec) => {
    const out = {};
    for (const { key } of BOOK_FIELDS) {
      const from = mapping[key];
      if (from) out[key] = from.startsWith("=") ? from.slice(1) : (rec[from] ?? "");
    }
    if (!out.years_left) {
      const months = num(out.months_left);
      const end = parseDate(out.loan_end);
      if (months > 0) out.years_left = String(Math.round((months / 12) * 100) / 100);
      else if (end != null && end > now) out.years_left = String(Math.round(((end - now) / 365.25) * 100) / 100);
    }
    if (!out.lvr) {
      const value = num(out.property_value);
      const balance = Math.abs(num(out.balance));
      if (value > 0 && balance > 0) out.lvr = String(Math.round((balance / value) * 1000) / 10);
    }
    return out;
  });
}

/**
 * How long a client is expected to stay with a new lender, in months: "6", "6 months", "18m",
 * "2 years", "1.5 yrs". Null for a blank, NaN for anything else.
 */
export function readStay(text) {
  const s = String(text ?? "").trim().toLowerCase();
  if (!s) return null;
  const hit = s.match(/^(\d+(?:\.\d+)?)\s*(m|mth|mths|mo|mos|month|months|y|yr|yrs|year|years)?$/);
  if (!hit) return NaN;
  return parseFloat(hit[1]) * (hit[2]?.startsWith("y") ? 12 : 1);
}

/**
 * Validate one CSV row into a loan, or return {error}. `references` is the user's table of
 * lenders' reference rates and `shared` the repository's, for a revert rate given as a
 * margin alone.
 */
export function toLoan(rec, brandNames, references = null, shared = null) {
  const given = (v) => String(v ?? "").trim() !== "";
  const reference = given(rec.reference_rate) ? num(rec.reference_rate) : null;
  const loan = {
    client: rec.client || rec.name || "",
    lenderInput: rec.lender || "",
    lender: resolveLender(rec.lender, brandNames),
    balance: Math.abs(num(rec.balance)), // some exports show what is owed as a negative
    rate: num(rec.rate),
    years: num(rec.years_left ?? rec.years),
    lvr: num(rec.lvr),
    annualFee: num(rec.annual_fee) || 0, // optional column: package or service fees paid today
    offset: YES.has(squash(rec.offset)), // optional column: the client uses an offset account
    fixedUntil: parseDate(rec.fixed_until), // optional column: last day of a fixed-rate term
    settled: parseDate(rec.settled), // optional column: settlement date of a loan the broker wrote
    stayMonths: readStay(rec.stay_months), // optional column: how long this client expects to stay with a new lender
    purpose: readPurpose(rec.purpose),
    repayment: readRepayment(rec.repayment),
    type: "VARIABLE",
  };
  // Optional columns: the rate the contract rolls to, as a figure or as a margin off the
  // lender's reference rate ("8.77 less 1.20", or "SVR less 1.20" with a reference_rate
  // column or the lender in the reference rates table).
  const revert = contractRevert(rec.revert_rate, { reference, loan, references, shared, product: rec.product });
  loan.revertRate = revert?.rate ?? null;
  loan.revertReference = revert?.reference ?? null;
  loan.revertMargin = revert?.margin ?? null;
  loan.revertListed = revert?.listed ?? null;
  loan.revertShared = revert?.shared ?? false;
  loan.revertProduct = revert?.product ?? null; // the product whose reference rate was taken, if not the standard one
  // The names are the book's columns, the same in both languages; what to put in them is translated.
  const problems = [];
  if (!(loan.balance > 0)) problems.push("balance");
  if (!(loan.rate >= MIN_RATE_PCT && loan.rate < 20)) problems.push(t("rate (as a percentage, e.g. 6.89)"));
  if (!(loan.years > 0 && loan.years <= MAX_YEARS)) problems.push("years_left");
  if (!loan.purpose) problems.push("purpose");
  if (!loan.repayment) problems.push("repayment");
  if (rec.fixed_until && loan.fixedUntil == null) problems.push(t("fixed_until (a date, e.g. 2027-03-31 or 31/03/2027)"));
  if ((given(rec.revert_rate) && !revert) || (loan.revertRate != null && !(loan.revertRate >= MIN_RATE_PCT && loan.revertRate < 20))) {
    // The examples in quotes are what the file may say, which is read in English.
    problems.push(
      t("revert_rate (a percentage, e.g. 7.49, or the reference rate and the margin, e.g. {example})", { example: '"8.77 less 1.20"' }),
    );
  }
  if (reference != null && !(reference >= MIN_RATE_PCT && reference < 20)) problems.push(t("reference_rate (as a percentage, e.g. 8.77)"));
  if (Number.isNaN(loan.stayMonths)) problems.push(t("stay_months (months, e.g. 6, or {example})", { example: '"2 years"' }));
  if (rec.settled && loan.settled == null) problems.push(t("settled (a date, e.g. 2025-06-30 or 30/06/2025)"));
  if (Number.isNaN(loan.lvr)) loan.lvr = null;
  else if (loan.lvr > 0 && loan.lvr <= 1.5) loan.lvr *= 100; // 0.74 exported for 74%
  return problems.length ? { ...loan, error: t("check {columns}", { columns: problems.join(t(", ")) }) } : loan;
}

/**
 * Scan a client book. A variable-rate client is flagged when a cheaper rate exists:
 *  - "Ask lender to reprice": their own lender publishes a rate at least `threshold` lower.
 *  - "Refinance candidate":   only another lender is at least `threshold` lower.
 * With a `panel`, refinance targets come from panel lenders only; repricing is unaffected.
 * The flag is decided on the rate gap alone; `target.net` then says what is left after fees.
 *
 * A client with `fixed_until` still ahead is on a fixed rate and is not compared, because leaving
 * early has break costs:
 *  - "expiring": the term ends within `fixedWindowDays`. The target is the variable rate to ask
 *                for at rollover (their lender's best, else the best on offer). The saving is
 *                against `revert.low`, the rate the loan is estimated to roll to (see
 *                estimateRevertRate); with no estimate, `revert` is null and no saving is stated.
 *  - "fixed":    the term ends later.
 *  - "break":    the term ends later, but a variable rate at least `threshold` lower would
 *                leave `minBreakGain` dollars or more by the end of the term, after the
 *                estimated break cost (see estimateBreakCost) and the cost of moving.
 *                `target.net` counts the break cost as an upfront cost and only the months
 *                left as saving; `termNet` is what is left by the end of the term. Largest first.
 * Both carry `breakCost`: dollars, or null when it cannot be estimated.
 * Once the date has passed the loan is scanned as variable.
 *
 * A client with a `settled` date less than `clawbackMonths` ago is inside the clawback window:
 * moving them to another lender can cost the broker the upfront commission. A refinance
 * candidate there becomes a reprice if the current lender publishes anything lower at all;
 * otherwise it stays a candidate and is marked `clawback`. 0 months turns this off.
 */
export function scanBook(
  records,
  rows,
  brandNames,
  {
    threshold = 0.25,
    panel = null,
    fees = null,
    switchCost = 0,
    today = new Date(),
    fixedWindowDays = 90,
    clawbackMonths = 24,
    cashback = null,
    cashbackChannel = "direct",
    stayMonths = null,
    references = null,
    sharedReferences = null,
    moves = null,
    minBreakGain = 500,
  } = {},
) {
  const now = dayOf(today);
  const results = records.map((rec) => {
    const loan = toLoan(rec, brandNames, references, sharedReferences);
    if (loan.error) return { loan, status: "error", note: loan.error, annual: 0 };
    const daysLeft = loan.fixedUntil == null ? null : loan.fixedUntil - now;
    // A fixed term with longer to run than the window: leaving means paying a break cost.
    const monthsLeft = daysLeft != null && daysLeft > fixedWindowDays ? daysLeft / DAYS_PER_MONTH : null;
    const breaking = monthsLeft == null ? null : estimateBreakCost(rows, loan, monthsLeft);
    // A fixed rate ending inside the window is moved when it ends, not today.
    const settleOn = daysLeft != null && daysLeft >= 0 && monthsLeft == null ? loan.fixedUntil : null;
    // What the file says about this client wins over the figure for the whole book.
    const stay = loan.stayMonths ?? stayMonths;
    const { best, atLender } = checkLoan(rows, loan, {
      limit: 1,
      settleOn,
      stayMonths: stay,
      panel,
      fees,
      switchCost,
      cashback,
      cashbackChannel,
      today,
      breakCost: breaking?.cost ?? 0,
    });
    const noMatch = panel ? t("no matching published rate on the panel") : t("no matching published rate");
    // What a counted cashback takes back on leaving early, and what was left out because of it.
    const repayNote = (o) =>
      o.repaid > 0
        ? t("{amount} of the cashback not counted: {terms}", { amount: dollars(o.repaid), terms: repayText(o.repay) })
        : t("cashback {terms}", { terms: repayText(o.repay) });
    // A cashback that would have counted, had the target not been a sister brand.
    const groupNote = (o) =>
      o?.group && cashbackAmount(cashback?.[feeKey(o.row)], cashbackChannel, loan, today) > 0
        ? t("same banking group as the current lender ({group}): no cashback counted", { group: o.group })
        : null;
    const unknownLender =
      loan.lenderInput && !loan.lender ? t("no published rates for {lender} in this data", { lender: `"${loan.lenderInput}"` }) : null;
    // A settlement date in the future is a typo, not a clawback risk.
    const settledMonths = loan.settled == null || loan.settled > now ? null : monthsBetween(loan.settled, now);
    const inClawback = settledMonths != null && settledMonths < clawbackMonths;
    const settledNote = inClawback ? settledInWindow(settledMonths, clawbackMonths) : null;
    const clawbackNote = () => t("{settled}: refinancing may claw back commission", { settled: settledNote });
    const fixedUntilNote = () => t("fixed until {date}", { date: isoDay(loan.fixedUntil) });
    const lvrNote = () => t("LVR unknown: target assumes the best LVR tier");
    if (monthsLeft != null) {
      const notes = [fixedUntilNote()];
      const lower = (o) => o && o.gap >= threshold - GAP_EPSILON;
      if (!breaking) {
        if (lower(atLender) || lower(best)) {
          const o = lower(atLender) ? atLender : best;
          const found = { rate: o.row.rate.toFixed(2), lender: displayName(o.row.brand) };
          notes.push(
            loan.lender
              ? t("{rate}% variable at {lender}, but no break cost can be estimated: the lender publishes no matching fixed rate", found)
              : t("{rate}% variable at {lender}, but no break cost can be estimated: the lender is not in this data", found),
          );
        }
        return { loan, best, atLender, status: "fixed", annual: 0, daysLeft, breakCost: null, note: notes.join(t("; ")) };
      }
      const basis = { lender: displayName(loan.lender), term: termLabel(breaking.fixedMonths), rate: breaking.rate.toFixed(2) };
      notes.push(
        breaking.cost > 0
          ? t("est. break cost {cost} ({lender}'s {term} fixed rate is now {rate}%)", { cost: dollars(breaking.cost), ...basis })
          : t("no break cost expected ({lender}'s {term} fixed rate is now {rate}%)", basis),
      );
      // Worth a quote when the saving over the months left clears every cost with room to
      // spare: the estimate is rough, so a few dollars ahead is not a reason to call.
      const pays = (o) => lower(o) && overFixedTerm(o, monthsLeft).termNet >= minBreakGain;
      const chosen = pays(atLender) ? atLender : pays(best) ? best : null;
      if (!chosen) {
        if (lower(atLender) || lower(best)) {
          notes.push(
            t("a lower variable rate would leave less than {amount} after the costs by the end of the term", { amount: dollars(minBreakGain) }),
          );
        }
        return { loan, best, atLender, status: "fixed", annual: 0, daysLeft, breakCost: breaking.cost, note: notes.join(t("; ")) };
      }
      const target = overFixedTerm(chosen, monthsLeft);
      const termNet = target.termNet;
      notes.push(t("about {amount} ahead by the end of the term after all costs", { amount: dollars(termNet) }));
      const clawback = inClawback && chosen !== atLender;
      if (clawback) notes.push(clawbackNote());
      if (loan.lvr == null) notes.push(lvrNote());
      if (target.repay) notes.push(repayNote(target));
      if (groupNote(target)) notes.push(groupNote(target));
      return {
        loan, best, atLender, status: "break", target, annual: chosen.annual, daysLeft, clawback,
        breakCost: breaking.cost, termNet, note: notes.join(t("; ")),
      };
    }
    if (daysLeft != null && daysLeft >= 0) {
      // What matters at rollover is the rate the loan lands on, not the fixed rate it leaves.
      const revert = rollRate(rows, loan, fees);
      const rolled = revert
        ? checkLoan(rows, { ...loan, rate: revert.low }, { limit: 1, panel, fees, switchCost, cashback, cashbackChannel, today, settleOn, stayMonths: stay })
        : { best, atLender };
      const target = rolled.atLender ?? rolled.best;
      const notes = [fixedUntilNote()];
      if (loan.revertRate == null && loan.revertMargin != null) {
        const m = loan.revertMargin;
        const margin = Math.abs(m).toFixed(2);
        notes.push(
          m >= 0
            ? t("contract gives {margin} below the reference rate: add a reference_rate, or list the lender's reference rate, to use it", { margin })
            : t("contract gives {margin} above the reference rate: add a reference_rate, or list the lender's reference rate, to use it", { margin }),
        );
      }
      if (revert?.contract) {
        // Where the figure is from: "contract: 8.77% less 1.20".
        const source = revert.reference != null ? t("contract: {basis}", { basis: marginText(revert.reference, revert.margin) }) : t("contract");
        const day = typeof revert.listed === "string" ? revert.listed : "";
        // Which table the reference rate was taken from, whose rate it is, and of what day.
        const product = revert.product;
        const listed = !revert.listed
          ? ""
          : revert.shared
            ? product
              ? day
                ? t("shared {product} reference rate of {day}", { product, day })
                : t("shared {product} reference rate", { product })
              : day
                ? t("shared reference rate of {day}", { day })
                : t("shared reference rate")
            : product
              ? day
                ? t("{product} reference rate listed {day}", { product, day })
                : t("{product} reference rate listed", { product })
              : day
                ? t("reference rate listed {day}", { day })
                : t("reference rate listed");
        // A reference rate moves with every rate change: an entry is used, and flagged when
        // the lender's variable rates have moved since it was made, or when it is old.
        const moved = day ? movesSince(moves, loan.lender, `${loan.purpose}_${loan.repayment}`, day) : null;
        const stale = !revert.listed
          ? ""
          : moved
            ? t("the lender's {moved}: check it is current", { moved: movedText(moved) })
            : staleText(day || null, today);
        const rate = revert.low.toFixed(2);
        notes.push(
          !listed
            ? t("rolls to {rate}% ({source})", { rate, source })
            : !stale
              ? t("rolls to {rate}% ({source}, {listed})", { rate, source, listed })
              : t("rolls to {rate}% ({source}, {listed}, {stale})", { rate, source, listed, stale }),
        );
      } else if (revert) {
        const lender = displayName(loan.lender);
        notes.push(
          revert.low === revert.high
            ? t("est. to roll to {low}% (from {lender}'s comparison rates)", { low: revert.low.toFixed(2), lender })
            : t("est. to roll to {low}–{high}% (from {lender}'s comparison rates)", {
                low: revert.low.toFixed(2),
                high: revert.high.toFixed(2),
                lender,
              }),
        );
      }
      if (rolled.atLender && rolled.best && rolled.best.row.rate < rolled.atLender.row.rate) {
        const lowest = { rate: rolled.best.row.rate.toFixed(2), lender: displayName(rolled.best.row.brand) };
        notes.push(panel ? t("lowest on the panel: {rate}% at {lender}", lowest) : t("lowest elsewhere: {rate}% at {lender}", lowest));
      }
      if (!target) notes.push(noMatch);
      if (unknownLender) notes.push(unknownLender);
      // A cashback that would count today but has to settle before the fixed term ends.
      const late = target && !target.group ? cashbackTier(cashback?.[feeKey(target.row)], cashbackChannel, loan, today) : null;
      if (late && target.row.brand !== loan.lender && lastSettlement(late) != null && lastSettlement(late) < settleOn) {
        notes.push(
          t("cashback at {lender} not counted: it must settle by {date}, before the fixed term ends", {
            lender: displayName(target.row.brand),
            date: isoDay(lastSettlement(late)),
          }),
        );
      }
      // Rolling over with the same lender is safe; the only target being another lender is not.
      const clawback = inClawback && !rolled.atLender && Boolean(rolled.best);
      if (clawback) notes.push(clawbackNote());
      // A saving only against an estimated revert rate, and only if the target beats it.
      const annual = revert && target && target.gap > 0 ? target.annual : 0;
      return {
        loan, best: rolled.best, atLender: rolled.atLender, status: "expiring", target, annual, daysLeft, clawback,
        revert, note: notes.join(t("; ")),
      };
    }
    if (!best && !atLender) return { loan, status: "none", note: noMatch, annual: 0 };
    let status = "ok";
    let target = best ?? atLender;
    if (atLender && atLender.gap >= threshold - GAP_EPSILON) {
      status = "reprice";
      target = atLender;
    } else if (best && best.gap >= threshold - GAP_EPSILON) {
      status = "refinance";
    }
    const notes = [];
    if (daysLeft != null) notes.push(t("fixed term ended {date}: check the rate is the current one", { date: isoDay(loan.fixedUntil) }));
    if (unknownLender) notes.push(unknownLender);
    let clawback = false;
    if (status === "refinance" && inClawback) {
      if (atLender && atLender.gap > 0) {
        // Any saving from the current lender beats losing the commission.
        notes.push(
          t("{settled}: reprice first ({lender} publishes {rate}%)", {
            settled: settledNote,
            lender: displayName(best.row.brand),
            rate: best.row.rate.toFixed(2),
          }),
        );
        status = "reprice";
        target = atLender;
      } else {
        clawback = true;
        notes.push(clawbackNote());
      }
    }
    // Without an LVR every tier matches, so the target may be a low-LVR rate the client can't get.
    if (loan.lvr == null && status !== "ok") notes.push(lvrNote());
    if (status === "refinance" && target.net.firstYear < 0) {
      notes.push(
        target.net.breakEvenMonths === Infinity
          ? t("yearly fees outweigh the lower rate")
          : t("costs take {months} months to recover", { months: Math.ceil(target.net.breakEvenMonths) }),
      );
    }
    if (status === "refinance" && target.repay) notes.push(repayNote(target));
    if (status === "refinance" && groupNote(target)) notes.push(groupNote(target));
    const note = notes.join(t("; "));
    return { loan, best, atLender, status, target, annual: status === "ok" ? 0 : target.annual, clawback, note };
  });
  // Fixed rates about to end come first, soonest first: they have a deadline.
  const order = { expiring: 0, reprice: 1, refinance: 2, break: 3, ok: 4, fixed: 5, none: 6, error: 7 };
  const within = (a, b) =>
    a.status === "break" && b.status === "break"
      ? b.termNet - a.termNet
      : a.daysLeft != null && b.daysLeft != null
        ? a.daysLeft - b.daysLeft
        : b.annual - a.annual;
  return results.sort((a, b) => order[a.status] - order[b.status] || within(a, b));
}
