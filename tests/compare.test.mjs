import { test } from "node:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  applyColumns,
  bestOffers,
  cashbackAmount,
  cashbackTier,
  cheaperWithoutOffset,
  checkFixedLoan,
  checkLoan,
  cleanReferences,
  sharedReferences,
  sharedToCheck,
  NOTIFY_LINKS,
  notifyLinks,
  referenceCsvProblems,
  csvHeader,
  comparisonRate,
  contractRevert,
  dayOf,
  estimateBreakCost,
  estimateRevertRate,
  referencesToCsv,
  referenceRows,
  namedProduct,
  csvCell,
  feeKey,
  impliedRevertRate,
  importReferences,
  isoDay,
  lastSettlement,
  lenderDeals,
  lenderGroup,
  listPriceAgainst,
  mapColumns,
  marginText,
  matches,
  missingColumns,
  monthlyRepayment,
  monthsBetween,
  netSavings,
  overFixedTerm,
  parseCsv,
  parseDate,
  readPurpose,
  readRepayment,
  readRevert,
  readStay,
  REFERENCE_STALE_DAYS,
  referenceAge,
  referenceFor,
  repayText,
  resolveLender,
  rollRate,
  sameGroup,
  scanBook,
  settleText,
  staleText,
  movesSince,
  movedText,
  entryMoves,
  recentMoves,
  suggestLenders,
  termLabel,
  tierClosed,
  tierEnds,
  toLoan,
} from "../site/compare.mjs";

const row = (o) => ({
  brand: "Bank A",
  product: "Basic",
  type: "VARIABLE",
  fixedMonths: null,
  rate: 6.5,
  comparisonRate: 6.55,
  purpose: "OO",
  repayment: "PI",
  lvrMin: null,
  lvrMax: null,
  balMin: null,
  balMax: null,
  ...o,
});
const profile = { purpose: "OO", repayment: "PI", lvr: 75, balance: 500000, type: "VARIABLE" };
const BRANDS = ["CommBank", "NATIONAL AUSTRALIA BANK", "Westpac", "ING BANK (Australia) Ltd", "ANZ", "ANZ Plus"];

test("P&I repayment matches the standard formula", () => {
  // $500k, 6%, 30 years -> $2,997.75/month
  assert.equal(monthlyRepayment(500000, 6, 30).toFixed(2), "2997.75");
  assert.equal(monthlyRepayment(500000, 6, 30, "IO"), 2500);
  assert.equal(monthlyRepayment(120000, 0, 10), 1000);
});

test("matches respects purpose, repayment, LVR and balance tiers", () => {
  assert.ok(matches(row(), profile));
  assert.ok(matches(row({ purpose: "ANY", repayment: "ANY" }), profile));
  assert.ok(!matches(row({ purpose: "INV" }), profile));
  assert.ok(!matches(row({ repayment: "IO" }), profile));
  assert.ok(matches(row({ lvrMin: 70.01, lvrMax: 80 }), profile));
  assert.ok(!matches(row({ lvrMin: 0, lvrMax: 60 }), profile));
  assert.ok(!matches(row({ lvrMin: 80.01, lvrMax: 90 }), profile));
  assert.ok(!matches(row({ balMin: 750000 }), profile));
  assert.ok(!matches(row({ type: "FIXED", fixedMonths: 24 }), profile));
  assert.ok(matches(row({ type: "FIXED", fixedMonths: 24 }), { ...profile, type: "FIXED", fixedMonths: 24 }));
  assert.ok(!matches(row({ type: "FIXED", fixedMonths: 36 }), { ...profile, type: "FIXED", fixedMonths: 24 }));
});

test("bestOffers keeps the cheapest row per lender, cheapest first", () => {
  const rows = [
    row({ brand: "A", rate: 6.4 }),
    row({ brand: "A", rate: 6.2, product: "Cheaper A" }),
    row({ brand: "B", rate: 6.3 }),
    row({ brand: "C", rate: 5.9, purpose: "INV" }),
  ];
  const got = bestOffers(rows, profile);
  assert.deepEqual(
    got.map((r) => [r.brand, r.rate]),
    [
      ["A", 6.2],
      ["B", 6.3],
    ],
  );
  assert.equal(bestOffers(rows, profile, { brand: "B" })[0].brand, "B");
});

test("checkLoan reports the market best and the best at the current lender", () => {
  const rows = [row({ brand: "Westpac", rate: 6.6 }), row({ brand: "Other", rate: 6.2 })];
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac" };
  const res = checkLoan(rows, loan);
  assert.equal(res.best.row.brand, "Other");
  assert.ok(Math.abs(res.best.gap - 0.8) < 1e-9);
  assert.ok(res.best.monthly > 0 && Math.abs(res.best.annual - res.best.monthly * 12) < 1e-6);
  assert.equal(res.atLender.row.brand, "Westpac");
});

test("offset: true keeps only products with an offset account", () => {
  const rows = [
    row({ brand: "Cheap", rate: 6.0 }),
    row({ brand: "Cheap", rate: 6.3, product: "Offset loan", offset: true }),
    row({ brand: "Other", rate: 6.2, offset: true }),
  ];
  assert.ok(matches(rows[0], profile));
  assert.ok(!matches(rows[0], { ...profile, offset: true }));
  assert.deepEqual(bestOffers(rows, profile).map((r) => r.rate), [6.0, 6.2]);
  assert.deepEqual(bestOffers(rows, { ...profile, offset: true }).map((r) => [r.brand, r.rate]), [
    ["Other", 6.2],
    ["Cheap", 6.3],
  ]);
  // The repricing ask is for a product with offset too.
  const loan = { ...profile, offset: true, rate: 7.0, years: 25, lender: "Cheap" };
  assert.equal(checkLoan(rows, loan).atLender.row.product, "Offset loan");
});

test("scanBook reads the offset column", () => {
  const rows = [row({ brand: "Cheap", rate: 6.0 }), row({ brand: "Other", rate: 6.6, offset: true })];
  const base = { lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const out = scanBook([{ ...base, client: "plain" }, { ...base, client: "offset", offset: "Yes" }], rows, ["Cheap", "Other"]);
  const byClient = Object.fromEntries(out.map((r) => [r.loan.client, r.target.row.brand]));
  assert.deepEqual(byClient, { plain: "Cheap", offset: "Other" });
  assert.equal(toLoan({ ...base, offset: "no" }, BRANDS).offset, false);
});

test("resolveLender maps broker shorthand to CDR brand names", () => {
  assert.equal(resolveLender("NAB", BRANDS), "NATIONAL AUSTRALIA BANK");
  assert.equal(resolveLender("Commonwealth Bank", BRANDS), "CommBank");
  assert.equal(resolveLender("westpac", BRANDS), "Westpac");
  assert.equal(resolveLender("ING", BRANDS), "ING BANK (Australia) Ltd");
  assert.equal(resolveLender("ANZ", BRANDS), "ANZ");
  assert.equal(resolveLender("Nowhere Bank", BRANDS), null);
  assert.equal(resolveLender("", BRANDS), null);
});

test("suggestLenders completes names, aliases and partial words", () => {
  const names = [...BRANDS, "St.George Bank", "Bank of Melbourne", "Great Southern Bank", "Southern Cross Credit Union"];
  assert.deepEqual(suggestLenders("na", names), ["NATIONAL AUSTRALIA BANK"]);
  assert.equal(suggestLenders("cba", names)[0], "CommBank");
  assert.equal(suggestLenders("commonw", names)[0], "CommBank");
  assert.deepEqual(suggestLenders("anz", names), ["ANZ", "ANZ Plus"]);
  assert.equal(suggestLenders("stgeo", names)[0], "St.George Bank");
  assert.equal(suggestLenders("melb", names)[0], "Bank of Melbourne");
  // Starting with the query beats containing the word.
  assert.deepEqual(suggestLenders("southern", names), ["Southern Cross Credit Union", "Great Southern Bank"]);
  assert.deepEqual(suggestLenders("  ", names), []);
  assert.deepEqual(suggestLenders("zzz", names), []);
  assert.equal(suggestLenders("bank", names, { limit: 2 }).length, 2);
  // Equal matches keep the caller's order (the page passes lenders with rates first).
  assert.deepEqual(suggestLenders("r", ["Regional Bank", "Rabobank"]), ["Regional Bank", "Rabobank"]);
});

test("lenderDeals returns one lender's cheapest products and one fixed rate per term", () => {
  const rows = [
    row({ brand: "A", product: "Basic", rate: 6.4 }),
    row({ brand: "A", product: "Basic", rate: 6.3 }),
    row({ brand: "A", product: "Offset", rate: 6.5 }),
    row({ brand: "A", product: "Low LVR", rate: 6.0, lvrMax: 60 }),
    row({ brand: "A", product: "Fix", type: "FIXED", fixedMonths: 36, rate: 6.2 }),
    row({ brand: "A", product: "Fix", type: "FIXED", fixedMonths: 12, rate: 6.6 }),
    row({ brand: "A", product: "Fix plus", type: "FIXED", fixedMonths: 12, rate: 6.45 }),
    row({ brand: "B", product: "Cheaper elsewhere", rate: 5.5 }),
  ];
  const got = lenderDeals(rows, profile, "A");
  assert.deepEqual(got.variable.map((r) => [r.product, r.rate]), [["Basic", 6.3], ["Offset", 6.5]]);
  assert.deepEqual(got.fixed.map((r) => [r.fixedMonths, r.rate]), [[12, 6.45], [36, 6.2]]);
  assert.deepEqual(lenderDeals(rows, profile, "Nobody"), { variable: [], fixed: [] });
  assert.equal(lenderDeals(rows, profile, "A", { variableLimit: 1 }).variable.length, 1);
});

test("cheaperWithoutOffset names the product an offset request hides", () => {
  const rows = [
    row({ brand: "A", product: "Full", rate: 8.34, offset: true }),
    row({ brand: "A", product: "Basic", rate: 7.29 }),
    row({ brand: "A", product: "Low LVR", rate: 6.5, lvrMax: 10 }),
    row({ brand: "B", product: "Elsewhere", rate: 5.5 }),
    row({ brand: "C", product: "Offset is cheapest", rate: 6.4, offset: true }),
    row({ brand: "C", product: "Basic", rate: 6.4 }),
    row({ brand: "D", product: "Only without", rate: 6.6 }),
  ];
  const wants = { ...profile, offset: true };
  assert.equal(cheaperWithoutOffset(rows, wants, "A").product, "Basic");
  assert.equal(cheaperWithoutOffset(rows, wants, "C"), null);
  assert.equal(cheaperWithoutOffset(rows, wants, "D").product, "Only without");
  assert.equal(cheaperWithoutOffset(rows, profile, "A"), null); // nothing is hidden
});

test("listPriceAgainst marks a rate a point or more above the middle of the market", () => {
  const rows = [6.2, 6.4, 6.6, 6.8, 8.3].map((rate, i) => row({ brand: `L${i}`, rate }));
  assert.equal(listPriceAgainst(rows, profile, 8.3), 6.6);
  assert.equal(listPriceAgainst(rows, profile, 7.6), 6.6);
  assert.equal(listPriceAgainst(rows, profile, 7.59), null);
  assert.equal(listPriceAgainst(rows.slice(1), profile, 8.3), null); // four lenders: no middle to speak of
  assert.equal(listPriceAgainst([...rows, row({ brand: "L5", rate: 7.0 })], profile, 8.3).toFixed(2), "6.70");
});

test("parseCsv handles quotes, CRLF, BOM and blank lines", () => {
  const text = '﻿Client,Lender,Balance\r\n"Smith, J",NAB,"$450,000"\r\n\r\nLee,CBA,300000\n';
  assert.deepEqual(parseCsv(text), [
    { client: "Smith, J", lender: "NAB", balance: "$450,000" },
    { client: "Lee", lender: "CBA", balance: "300000" },
  ]);
  assert.deepEqual(parseCsv(""), []);
});

test("toLoan validates fields and names what is wrong", () => {
  const ok = toLoan(
    { client: "A", lender: "NAB", balance: "$450,000", rate: "6.89%", years_left: "26", lvr: "72", purpose: "Owner Occupied", repayment: "P&I" },
    BRANDS,
  );
  assert.equal(ok.error, undefined);
  assert.equal(ok.balance, 450000);
  assert.equal(ok.rate, 6.89);
  assert.equal(ok.lender, "NATIONAL AUSTRALIA BANK");
  const bad = toLoan({ client: "B", balance: "", rate: "abc", years_left: "20", purpose: "??", repayment: "IO" }, BRANDS);
  assert.match(bad.error, /balance/);
  assert.match(bad.error, /rate/);
  assert.match(bad.error, /purpose/);
});

test("parseCsv normalises header spelling", () => {
  const [rec] = parseCsv("Client,Years Left,LVR %,Purpose\nA,25,70,Owner-Occupied\n");
  assert.deepEqual(Object.keys(rec), ["client", "years_left", "lvr", "purpose"]);
  const loan = toLoan({ ...rec, balance: "1", rate: "6", repayment: "P & I" }, BRANDS);
  assert.equal(loan.error, undefined);
  assert.equal(loan.purpose, "OO");
  assert.equal(loan.repayment, "PI");
});

test("toLoan rejects a rate typed as a fraction", () => {
  const loan = toLoan({ balance: "500000", rate: "0.0689", years_left: "25", purpose: "OO", repayment: "PI" }, BRANDS);
  assert.match(loan.error, /rate/);
});

test("scanBook flags a gap exactly equal to the threshold despite float noise", () => {
  const rows = [row({ brand: "Westpac", rate: 6.64 })];
  const base = { client: "x", lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const [res] = scanBook([{ ...base, rate: "6.89" }], rows, ["Westpac"], { threshold: 0.25 });
  assert.equal(res.status, "reprice");
});

test("scanBook warns when LVR is missing", () => {
  const rows = [row({ brand: "Cheap", rate: 6.0, lvrMin: 0, lvrMax: 60 })];
  const base = { client: "x", lender: "", balance: "500000", years_left: "25", purpose: "OO", repayment: "PI" };
  const [res] = scanBook([{ ...base, rate: "7" }], rows, ["Cheap"]);
  assert.equal(res.status, "refinance");
  assert.match(res.note, /LVR unknown/);
});

test("scanBook flags reprice before refinance and sorts by saving", () => {
  const rows = [
    row({ brand: "Westpac", rate: 6.5 }),
    row({ brand: "CommBank", rate: 6.6 }),
    row({ brand: "Cheap Bank", rate: 6.1 }),
  ];
  const brands = ["Westpac", "CommBank", "Cheap Bank"];
  const base = { balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const out = scanBook(
    [
      { ...base, client: "fine", lender: "Cheap Bank", rate: "6.2" },
      { ...base, client: "reprice", lender: "Westpac", rate: "7.2" },
      { ...base, client: "refi", lender: "CommBank", rate: "6.75" },
      { ...base, client: "broken", lender: "Westpac", rate: "" },
    ],
    rows,
    brands,
    { threshold: 0.25 },
  );
  assert.deepEqual(
    out.map((r) => [r.loan.client, r.status]),
    [
      ["reprice", "reprice"],
      ["refi", "refinance"],
      ["fine", "ok"],
      ["broken", "error"],
    ],
  );
  assert.equal(out[0].target.row.brand, "Westpac");
  assert.equal(out[1].target.row.brand, "Cheap Bank");
  assert.equal(out[2].annual, 0);
});

test("a panel limits market offers but never the current lender", () => {
  const rows = [
    row({ brand: "Westpac", rate: 6.6 }),
    row({ brand: "Tiny Mutual", rate: 6.0 }),
    row({ brand: "Panel Bank", rate: 6.3 }),
  ];
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac" };
  const panel = new Set(["Panel Bank"]);
  assert.deepEqual(bestOffers(rows, profile, { panel }).map((r) => r.brand), ["Panel Bank"]);
  const res = checkLoan(rows, loan, { panel });
  assert.deepEqual(res.offers.map((o) => o.row.brand), ["Panel Bank"]);
  assert.equal(res.atLender.row.brand, "Westpac"); // not on the panel, still checked
  assert.equal(checkLoan(rows, loan).best.row.brand, "Tiny Mutual");
  assert.equal(checkLoan(rows, loan, { panel: new Set() }).best, null);
});

test("scanBook takes refinance targets from the panel only", () => {
  const rows = [
    row({ brand: "Westpac", rate: 6.9 }),
    row({ brand: "Tiny Mutual", rate: 6.0 }),
    row({ brand: "Panel Bank", rate: 6.3 }),
  ];
  const brands = ["Westpac", "Tiny Mutual", "Panel Bank"];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const book = [{ ...base, client: "a", rate: "7.0" }];
  assert.equal(scanBook(book, rows, brands)[0].target.row.brand, "Tiny Mutual");
  const [onPanel] = scanBook(book, rows, brands, { panel: new Set(["Panel Bank"]) });
  assert.equal(onPanel.status, "refinance");
  assert.equal(onPanel.target.row.brand, "Panel Bank");
  // No panel lender matches: the current lender still decides between reprice and OK.
  const [empty] = scanBook(book, rows, brands, { panel: new Set() });
  assert.equal(empty.status, "ok");
  const [reprice] = scanBook([{ ...base, client: "b", rate: "7.4" }], rows, brands, { panel: new Set() });
  assert.equal(reprice.status, "reprice");
  // Lender unknown and nothing on the panel: say so rather than "OK".
  const [none] = scanBook([{ ...base, client: "c", lender: "", rate: "7.4" }], rows, brands, { panel: new Set() });
  assert.equal(none.status, "none");
  assert.match(none.note, /panel/);
});

test("netSavings counts switching costs, lender fees and the fee already paid", () => {
  // $200/month saved; $800 to leave plus $400 set-up; $360/year in fees at the new lender.
  const net = netSavings(200, { upfront: 400, annual: 360 }, { switchCost: 800 });
  assert.equal(net.upfront, 1200);
  assert.equal(net.netMonthly, 170);
  assert.equal(net.firstYear, 170 * 12 - 1200);
  assert.ok(Math.abs(net.breakEvenMonths - 1200 / 170) < 1e-9);
  assert.equal(net.feesKnown, true);
  // The client already pays a $395 package fee: moving to a no-fee product saves that too.
  assert.equal(netSavings(100, { upfront: 0, annual: 0 }, { currentAnnualFee: 395 }).firstYear, 1200 + 395);
  // Same lender: nothing to pay to switch, the yearly fee still counts.
  const reprice = netSavings(200, { upfront: 400, annual: 360 }, { switchCost: 800, sameLender: true });
  assert.equal(reprice.upfront, 0);
  assert.equal(reprice.firstYear, 170 * 12);
  assert.equal(reprice.breakEvenMonths, 0);
  // Yearly fees eat the saving: it never pays back.
  assert.equal(netSavings(20, { upfront: 0, annual: 395 }, { switchCost: 800 }).breakEvenMonths, Infinity);
  // No published fee list: switching costs still count, and the gap is flagged.
  const unknown = netSavings(200, null, { switchCost: 800 });
  assert.equal(unknown.firstYear, 2400 - 800);
  assert.equal(unknown.feesKnown, false);
});

test("checkLoan nets each offer, and treats the current lender as a reprice", () => {
  const rows = [
    row({ brand: "Westpac", productId: "w", rate: 6.6 }),
    row({ brand: "Other", productId: "o", rate: 6.2 }),
  ];
  const fees = { [feeKey(rows[0])]: { upfront: 600, annual: 0 }, [feeKey(rows[1])]: { upfront: 300, annual: 120 } };
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac", annualFee: 0 };
  const res = checkLoan(rows, loan, { fees, switchCost: 800 });
  assert.equal(res.best.net.upfront, 1100);
  assert.ok(Math.abs(res.best.net.firstYear - (res.best.annual - 120 - 1100)) < 1e-6);
  assert.equal(res.atLender.net.upfront, 0);
  assert.ok(Math.abs(res.atLender.net.firstYear - res.atLender.annual) < 1e-6);
  // Without a fee map (older data file) the gross figures are unchanged and nothing throws.
  const plain = checkLoan(rows, loan);
  assert.equal(plain.best.net.feesKnown, false);
  assert.ok(Math.abs(plain.best.net.firstYear - plain.best.annual) < 1e-6);
});

test("scanBook reads annual_fee and notes a refinance that costs more than it saves", () => {
  const rows = [row({ brand: "Cheap Bank", productId: "c", rate: 6.5 })];
  const fees = { [feeKey(rows[0])]: { upfront: 600, annual: 395 } };
  const base = { lender: "", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const book = [
    { ...base, client: "small", balance: "60000", rate: "6.8" },
    { ...base, client: "slow", balance: "200000", rate: "7.0" },
    { ...base, client: "worth it", balance: "900000", rate: "7.2" },
    { ...base, client: "pays a package fee", balance: "60000", rate: "6.8", annual_fee: "$395" },
  ];
  const out = Object.fromEntries(scanBook(book, rows, ["Cheap Bank"], { fees, switchCost: 800 }).map((r) => [r.loan.client, r]));
  assert.equal(out.small.status, "refinance"); // the flag is the rate gap; the note carries the cost
  assert.match(out.small.note, /yearly fees outweigh/);
  assert.match(out.slow.note, /months to recover/);
  assert.equal(out["worth it"].note, "");
  assert.ok(out["worth it"].target.net.firstYear > 0);
  assert.equal(out["pays a package fee"].loan.annualFee, 395);
  assert.match(out["pays a package fee"].note, /months to recover/);
});

test("parseDate reads ISO and day-first dates, and rejects the rest", () => {
  const day = parseDate("2027-03-31");
  assert.equal(isoDay(day), "2027-03-31");
  assert.equal(parseDate("31/03/2027"), day);
  assert.equal(parseDate("31-3-27"), day);
  assert.equal(parseDate(" 31.03.2027 "), day);
  assert.equal(parseDate("2027-3-31"), day);
  assert.equal(parseDate("03/31/2027"), null); // month first
  assert.equal(parseDate("31/02/2027"), null);
  assert.equal(parseDate("March 2027"), null);
  assert.equal(parseDate(""), null);
  assert.equal(parseDate(undefined), null);
  assert.equal(dayOf(new Date(2027, 2, 31, 23, 59)), day);
  assert.equal(parseDate("2027-04-01") - day, 1);
});

test("toLoan reads fixed_until and names a bad date", () => {
  const base = { balance: "500000", rate: "6", years_left: "25", purpose: "OO", repayment: "PI" };
  assert.equal(toLoan(base, BRANDS).fixedUntil, null);
  assert.equal(isoDay(toLoan({ ...base, fixed_until: "1/7/2027" }, BRANDS).fixedUntil), "2027-07-01");
  assert.match(toLoan({ ...base, fixed_until: "next year" }, BRANDS).error, /fixed_until/);
});

test("scanBook handles fixed rates by how soon they end", () => {
  const rows = [row({ brand: "Westpac", rate: 6.5 }), row({ brand: "Cheap Bank", rate: 6.1 })];
  const brands = ["Westpac", "Cheap Bank"];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const today = new Date(2027, 0, 15);
  const out = scanBook(
    [
      { ...base, client: "variable", rate: "7.2" },
      { ...base, client: "far", rate: "5.9", fixed_until: "2028-06-30" },
      { ...base, client: "soon", rate: "5.9", fixed_until: "15/04/2027" }, // exactly 90 days
      { ...base, client: "sooner", rate: "7.9", fixed_until: "2027-01-15" }, // ends today
      { ...base, client: "just outside", rate: "5.9", fixed_until: "2027-04-16" },
      { ...base, client: "ended", rate: "7.2", fixed_until: "2027-01-14" },
      { ...base, client: "elsewhere", lender: "", rate: "5.9", fixed_until: "2027-02-01" },
    ],
    rows,
    brands,
    { today },
  );
  assert.deepEqual(
    out.map((r) => [r.loan.client, r.status]),
    [
      ["sooner", "expiring"],
      ["elsewhere", "expiring"],
      ["soon", "expiring"],
      ["variable", "reprice"],
      ["ended", "reprice"],
      ["just outside", "fixed"],
      ["far", "fixed"],
    ],
  );
  const by = Object.fromEntries(out.map((r) => [r.loan.client, r]));
  // The rollover target is the client's own lender, with the cheaper lender in the note.
  assert.equal(by.soon.target.row.brand, "Westpac");
  assert.equal(by.soon.daysLeft, 90);
  assert.equal(by.soon.annual, 0);
  assert.match(by.soon.note, /fixed until 2027-04-15; lowest elsewhere: 6\.10% at Cheap Bank/);
  assert.equal(by.sooner.daysLeft, 0);
  assert.equal(by.sooner.annual, 0); // a rate gap on a fixed loan is not a saving
  assert.equal(by.elsewhere.target.row.brand, "Cheap Bank");
  assert.equal(by.far.target, undefined);
  assert.equal(by.far.note, "fixed until 2028-06-30");
  assert.match(by.ended.note, /fixed term ended 2027-01-14/);
  // A wider window pulls the next one in; a panel changes the wording.
  const wide = scanBook([{ ...base, client: "x", rate: "5.9", fixed_until: "2027-04-16" }], rows, brands, {
    today,
    fixedWindowDays: 120,
    panel: new Set(["Cheap Bank"]),
  });
  assert.equal(wide[0].status, "expiring");
  assert.match(wide[0].note, /lowest on the panel/);
});

test("monthsBetween counts whole months", () => {
  const d = parseDate;
  assert.equal(monthsBetween(d("2025-01-31"), d("2025-02-28")), 0);
  assert.equal(monthsBetween(d("2025-01-31"), d("2025-03-01")), 1);
  assert.equal(monthsBetween(d("2025-01-15"), d("2027-01-14")), 23);
  assert.equal(monthsBetween(d("2025-01-15"), d("2027-01-15")), 24);
  assert.equal(monthsBetween(d("2027-01-15"), d("2027-01-15")), 0);
});

test("scanBook keeps recently settled loans away from a refinance", () => {
  const rows = [row({ brand: "Westpac", rate: 6.8 }), row({ brand: "Cheap Bank", rate: 6.1 })];
  const brands = ["Westpac", "Cheap Bank"];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const today = new Date(2027, 0, 15);
  const book = [
    { ...base, client: "old", rate: "6.9", settled: "2024-06-30" },
    { ...base, client: "no date", rate: "6.9" },
    { ...base, client: "recent", rate: "6.9", settled: "15/04/2026" }, // lender is 0.10 lower: under the threshold
    { ...base, client: "stuck", rate: "6.7", settled: "2026-12-20" }, // lender has nothing lower
    { ...base, client: "edge", rate: "6.7", settled: "2025-01-15" }, // exactly 24 months: outside
    { ...base, client: "typo", rate: "6.7", settled: "2028-01-01" },
  ];
  const by = Object.fromEntries(scanBook(book, rows, brands, { today }).map((r) => [r.loan.client, r]));
  assert.equal(by.old.status, "refinance");
  assert.equal(by.old.clawback, false);
  assert.equal(by["no date"].status, "refinance");
  // Inside the window with a lower rate at the current lender: reprice instead.
  assert.equal(by.recent.status, "reprice");
  assert.equal(by.recent.target.row.brand, "Westpac");
  assert.equal(by.recent.clawback, false);
  assert.match(by.recent.note, /settled 9 months ago, inside the 24-month clawback window: reprice first \(Cheap Bank publishes 6\.10%\)/);
  // Inside the window and only another lender is cheaper: still a candidate, but marked.
  assert.equal(by.stuck.status, "refinance");
  assert.equal(by.stuck.clawback, true);
  assert.match(by.stuck.note, /settled less than a month ago.*may claw back commission/);
  assert.equal(by.edge.clawback, false);
  assert.equal(by.typo.clawback, false);
  // A shorter window, or none, lets them through.
  const short = scanBook(book, rows, brands, { today, clawbackMonths: 6 });
  assert.equal(short.find((r) => r.loan.client === "recent").status, "refinance");
  assert.equal(short.find((r) => r.loan.client === "stuck").clawback, true);
  assert.ok(scanBook(book, rows, brands, { today, clawbackMonths: 0 }).every((r) => !r.clawback));
  assert.match(toLoan({ ...base, rate: "6.9", settled: "last June" }, brands).error, /settled/);
});

test("scanBook marks a fixed rate ending inside the clawback window only when it must move lender", () => {
  const rows = [row({ brand: "Westpac", rate: 6.8 }), row({ brand: "Cheap Bank", rate: 6.1 })];
  const base = { balance: "500000", rate: "5.9", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const dates = { fixed_until: "2027-02-01", settled: "2026-02-01" };
  const out = scanBook(
    [
      { ...base, ...dates, client: "stays", lender: "Westpac" },
      { ...base, ...dates, client: "moves", lender: "Gone Bank" },
    ],
    rows,
    ["Westpac", "Cheap Bank"],
    { today: new Date(2027, 0, 15) },
  );
  const by = Object.fromEntries(out.map((r) => [r.loan.client, r]));
  assert.equal(by.stays.clawback, false);
  assert.equal(by.moves.clawback, true);
  assert.match(by.moves.note, /clawback window/);
});

test("a cashback offsets the cost of moving, never a reprice", () => {
  const net = netSavings(200, { upfront: 400, annual: 0 }, { switchCost: 800, cashback: 2000 });
  assert.equal(net.upfront, 1200);
  assert.equal(net.cashback, 2000);
  assert.equal(net.firstYear, 2400 - 1200 + 2000);
  assert.equal(net.breakEvenMonths, 0); // the cashback covers the costs
  assert.equal(netSavings(200, { upfront: 400, annual: 0 }, { switchCost: 800, cashback: 600 }).breakEvenMonths, 3);
  const reprice = netSavings(200, null, { switchCost: 800, cashback: 2000, sameLender: true });
  assert.equal(reprice.cashback, 0);
  assert.equal(reprice.firstYear, 2400);
  // Still never worth it when the yearly fees eat the saving, cashback or not.
  assert.equal(netSavings(20, { upfront: 0, annual: 395 }, { cashback: 2000 }).breakEvenMonths, Infinity);
});

test("checkLoan and scanBook count the low end of a cashback only when given the map", () => {
  const rows = [row({ brand: "Westpac", productId: "w", rate: 6.6 }), row({ brand: "Other", productId: "o", rate: 6.2 })];
  const cashback = { [feeKey(rows[1])]: { min: 2000, max: 4000, info: [] }, [feeKey(rows[0])]: { min: 3000, max: 3000, info: [] } };
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac" };
  const counted = checkLoan(rows, loan, { switchCost: 800, cashback });
  assert.equal(counted.best.net.cashback, 2000);
  assert.ok(Math.abs(counted.best.net.firstYear - (counted.best.annual - 800 + 2000)) < 1e-6);
  assert.equal(counted.atLender.net.cashback, 0); // staying put earns no cashback
  assert.equal(checkLoan(rows, loan, { switchCost: 800 }).best.net.cashback, 0);
  const base = { lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const [scan] = scanBook([{ ...base, client: "a" }], rows, ["Westpac", "Other"], { switchCost: 800, cashback });
  assert.equal(scan.target.net.cashback, 2000);
});

test("estimateBreakCost uses the lender's fixed rate for the term nearest the time left", () => {
  const fixed = (brand, fixedMonths, rate, extra = {}) => row({ brand, type: "FIXED", fixedMonths, rate, ...extra });
  const rows = [
    fixed("Westpac", 12, 6.4),
    fixed("Westpac", 12, 6.2, { purpose: "INV" }), // another kind of loan
    fixed("Westpac", 24, 6.0),
    fixed("Westpac", 36, 5.9),
    fixed("Other", 24, 5.0),
    row({ brand: "Westpac", rate: 5.5 }), // variable rates are not a reference
  ];
  const loan = { ...profile, lender: "Westpac", rate: 7.0, balance: 500000 };
  assert.deepEqual(estimateBreakCost(rows, loan, 22), { cost: 0.01 * 500000 * (22 / 12), rate: 6.0, fixedMonths: 24 });
  assert.equal(estimateBreakCost(rows, loan, 5).fixedMonths, 12);
  assert.equal(estimateBreakCost(rows, loan, 18).rate, 6.0); // halfway: the lower rate, the higher cost
  assert.equal(estimateBreakCost(rows, { ...loan, rate: 5.8 }, 22).cost, 0); // rates have risen since
  assert.equal(estimateBreakCost(rows, { ...loan, lender: "Nobody" }, 22), null);
  assert.equal(estimateBreakCost(rows, { ...loan, lender: null }, 22), null);
  assert.equal(estimateBreakCost(rows, loan, 0), null);
  // The loan's offset need does not hide the lender's fixed rates.
  assert.equal(estimateBreakCost(rows, { ...loan, offset: true }, 22).rate, 6.0);
});

test("a break cost is paid even on a move within the lender", () => {
  const net = netSavings(300, { upfront: 400, annual: 0 }, { switchCost: 800, breakCost: 1500, sameLender: true });
  assert.equal(net.upfront, 1500);
  assert.equal(net.breakEvenMonths, 5);
  assert.equal(netSavings(300, { upfront: 400, annual: 0 }, { switchCost: 800, breakCost: 1500 }).upfront, 2700);
});

test("scanBook flags a fixed loan only when the saving repays the break cost in time", () => {
  const today = new Date("2027-01-15T10:00:00+10:00");
  const fixed = (fixedMonths, rate) => row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths, rate });
  const rows = [
    row({ brand: "Westpac", productId: "w", rate: 6.9 }),
    row({ brand: "Other", productId: "o", rate: 6.0 }),
    fixed(12, 6.6),
    fixed(24, 6.5),
  ];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const book = [
    { ...base, client: "worth it", rate: "7.0", fixed_until: "2029-01-15" },
    { ...base, client: "locked low", rate: "5.5", fixed_until: "2029-01-15" },
    { ...base, client: "too short", rate: "7.0", fixed_until: "2027-06-15" },
    { ...base, client: "no fixed rates", lender: "Other", rate: "7.0", fixed_until: "2029-01-15" },
    { ...base, client: "recent", rate: "7.0", fixed_until: "2029-01-15", settled: "2026-06-01" },
  ];
  const scan = scanBook(book, rows, ["Westpac", "Other"], { today, switchCost: 800 });
  const by = Object.fromEntries(scan.map((r) => [r.loan.client, r]));

  const worth = by["worth it"];
  assert.equal(worth.status, "break");
  assert.equal(worth.target.row.brand, "Other");
  const months = worth.daysLeft / (365.25 / 12);
  assert.ok(Math.abs(worth.breakCost - 0.005 * 500000 * (months / 12)) < 1e-6); // 7.0% against the 2-year 6.5%
  assert.ok(Math.abs(worth.target.net.upfront - (worth.breakCost + 800)) < 1e-6);
  assert.ok(worth.target.net.breakEvenMonths < months);
  assert.ok(worth.termNet > 0);
  assert.match(worth.note, /est\. break cost \$5,003 \(Westpac's 2-year fixed rate is now 6\.50%\)/);
  assert.match(worth.note, /ahead by the end of the term/);

  assert.equal(by["locked low"].status, "fixed");
  assert.equal(by["locked low"].breakCost, 0);
  assert.match(by["locked low"].note, /no break cost expected/);

  // Five months left: $800 to move and the break cost are not repaid in time by Other,
  // and Westpac's own variable rate is not lower by the threshold.
  assert.equal(by["too short"].status, "fixed");
  assert.ok(by["too short"].breakCost > 0);
  assert.match(by["too short"].note, /less than \$500 after the costs/);
  // A gain is only worth a call above the margin asked for.
  const strict = scanBook(book, rows, ["Westpac", "Other"], { today, switchCost: 800, minBreakGain: 2000 });
  assert.ok(strict.every((r) => r.status === "fixed"));
  const bigger = scanBook([book[0], { ...book[0], client: "bigger", balance: "900000" }], rows, ["Westpac", "Other"], { today, switchCost: 800 });
  assert.deepEqual(bigger.map((r) => r.loan.client), ["bigger", "worth it"]);

  assert.equal(by["no fixed rates"].status, "fixed");
  assert.equal(by["no fixed rates"].breakCost, null);

  assert.equal(by["recent"].status, "break");
  assert.equal(by["recent"].clawback, true);
  assert.deepEqual(scan.map((r) => r.status), ["break", "break", "fixed", "fixed", "fixed"]);
});

test("mapColumns finds a CRM export's headers and keeps one header per field", () => {
  const csv =
    "Client Name,Current Lender,Loan Amount,Current Balance ($),Interest Rate (%),Remaining Term (Months),Security Value," +
    "Loan Purpose,Repayment Type,Fixed Rate Expiry Date,Settlement Date,Notes\n" +
    'Pat Lee,CBA,"$650,000","$612,000.00",6.99%,324,"$830,000",Owner Occupied,Principal & Interest,31 Mar 2027,2024-08-16T00:00:00,x\n';
  const records = parseCsv(csv);
  const mapping = mapColumns(Object.keys(records[0]));
  assert.equal(mapping.client, "client_name");
  assert.equal(mapping.lender, "current_lender");
  assert.equal(mapping.balance, "current_balance"); // the balance, not the amount first borrowed
  assert.equal(mapping.rate, "interest_rate");
  assert.equal(mapping.years_left, "");
  assert.equal(mapping.months_left, "remaining_term_months");
  assert.equal(mapping.lvr, "");
  assert.equal(mapping.property_value, "security_value");
  assert.equal(mapping.fixed_until, "fixed_rate_expiry_date");
  assert.equal(mapping.settled, "settlement_date");
  assert.deepEqual(missingColumns(mapping), []);

  const [rec] = applyColumns(records, mapping, { today: new Date(2026, 11, 15) });
  assert.equal(rec.years_left, "27");
  assert.equal(rec.lvr, "73.7");
  const loan = toLoan(rec, BRANDS);
  assert.equal(loan.error, undefined);
  assert.equal(loan.client, "Pat Lee");
  assert.equal(loan.balance, 612000);
  assert.equal(loan.rate, 6.99);
  assert.equal(loan.purpose, "OO");
  assert.equal(loan.repayment, "PI");
  assert.equal(isoDay(loan.fixedUntil), "2027-03-31");
  assert.equal(isoDay(loan.settled), "2024-08-16");
});

test("mapColumns honours saved choices, fills and names what is missing", () => {
  const headers = ["borrower", "bank", "loan_amount", "rate", "maturity_date", "type", "amount"];
  const auto = mapColumns(headers);
  assert.equal(auto.balance, "loan_amount");
  assert.equal(auto.loan_end, "maturity_date");
  assert.deepEqual(missingColumns(auto), ["Purpose", "Repayment type"]);

  const saved = { balance: "amount", purpose: "type", repayment: "=PI", lender: "", client: "gone", rate: "=7" };
  const mapping = mapColumns(headers, saved);
  assert.equal(mapping.balance, "amount");
  assert.equal(mapping.purpose, "type");
  assert.equal(mapping.repayment, "=PI");
  assert.equal(mapping.lender, ""); // left out on purpose
  assert.equal(mapping.client, "borrower"); // the saved header is not in this file
  assert.equal(mapping.rate, "rate"); // not a fill this field offers
  assert.deepEqual(missingColumns(mapping), []);

  const today = new Date(2026, 11, 15);
  const [rec] = applyColumns(
    [{ borrower: "A", bank: "Westpac", loan_amount: "1", rate: "7.1", maturity_date: "15/12/2046", type: "Investment", amount: "-400000" }],
    mapping,
    { today },
  );
  assert.deepEqual(rec, {
    client: "A", balance: "-400000", rate: "7.1", loan_end: "15/12/2046", purpose: "Investment", repayment: "PI", years_left: "20",
  });
  const loan = toLoan(rec, BRANDS);
  assert.equal(loan.error, undefined);
  assert.equal(loan.balance, 400000);
  assert.equal(loan.years, 20);
  assert.equal(loan.lender, null);
  assert.deepEqual(missingColumns(mapColumns(["client"])), ["Balance", "Interest rate (%)", "Years left", "Purpose", "Repayment type"]);
  assert.equal(mapColumns(["years", "term"], { years_left: "=25" }).years_left, "=25");

  // "Loan Type" is the purpose in one export and the rate type in another: look at the values.
  const typed = ["loan_type", "interest_type"];
  assert.equal(mapColumns(typed).purpose, "loan_type");
  assert.equal(mapColumns(typed, {}, [{ loan_type: "Investment", interest_type: "Variable" }]).purpose, "loan_type");
  const rateTypes = mapColumns(typed, {}, [{ loan_type: "Variable", interest_type: "Fixed" }, { loan_type: "Fixed", interest_type: "" }]);
  assert.equal(rateTypes.purpose, "");
  assert.equal(rateTypes.repayment, "");
  assert.equal(mapColumns(typed, {}, [{ loan_type: "Variable", interest_type: "Interest Only" }]).repayment, "interest_type");
});

test("purpose, repayment, LVR and dates are read the way exports write them", () => {
  assert.equal(readPurpose("Investment - Residential"), "INV");
  assert.equal(readPurpose("Non Owner Occupied"), "INV");
  assert.equal(readPurpose("Owner Occupied (PPOR)"), "OO");
  assert.equal(readPurpose("Owner-Occupier"), "OO");
  assert.equal(readPurpose("Variable"), null);
  assert.equal(readRepayment("Principal & Interest"), "PI");
  assert.equal(readRepayment("P and I"), "PI");
  assert.equal(readRepayment("Interest Only (5 yrs)"), "IO");
  assert.equal(readRepayment("IO"), "IO");
  assert.equal(readRepayment("Fixed"), null);
  const base = { lender: "Westpac", balance: "500000", rate: "7", years_left: "25", purpose: "OO", repayment: "PI" };
  assert.equal(toLoan({ ...base, lvr: "0.74" }, BRANDS).lvr, 74);
  assert.equal(toLoan({ ...base, lvr: "74%" }, BRANDS).lvr, 74);
  const day = parseDate("2027-03-31");
  assert.equal(parseDate("31 Mar 2027"), day);
  assert.equal(parseDate("31-March-27"), day);
  assert.equal(parseDate("2027-03-31T00:00:00.000Z"), day);
  assert.equal(parseDate("31/03/2027 12:00 AM"), day);
  assert.equal(parseDate("31 Foo 2027"), null);
});

test("comparisonRate folds the fixed rate, the revert rate and the fees into one rate", () => {
  assert.ok(Math.abs(comparisonRate(6.5, 6.5, 24) - 6.5) < 1e-6); // nothing changes, nothing to add
  const rolling = comparisonRate(6.34, 6.6, 24);
  assert.ok(rolling > 6.34 && rolling < 6.6);
  assert.ok(comparisonRate(6.34, 6.6, 60) < rolling); // longer on the lower rate
  assert.ok(comparisonRate(6.34, 6.6, 24, { upfront: 600 }) > rolling);
  assert.ok(comparisonRate(6.34, 6.6, 24, { annual: 395 }) > rolling + 0.2);
});

test("impliedRevertRate reads the revert rate back out of a comparison rate", () => {
  const fixed = (o) => row({ type: "FIXED", fixedMonths: 24, rate: 6.34, ...o });
  // Round trip, with and without fees.
  for (const fees of [null, { upfront: 600, annual: 0 }, { upfront: 0, annual: 395 }]) {
    const comparison = comparisonRate(6.34, 7.1, 24, fees ?? {});
    assert.equal(impliedRevertRate(fixed({ comparisonRate: comparison }), fees), 7.1);
  }
  // A lender that publishes its revert rate (6.60%) beside a 6.34% two-year rate, a 6.60%
  // comparison rate and a $600 set-up fee: the fees matter.
  const published = fixed({ comparisonRate: 6.6 });
  assert.ok(Math.abs(impliedRevertRate(published, { upfront: 600, annual: 0 }) - 6.6) <= 0.02);
  assert.ok(impliedRevertRate(published, null) > 6.62);
  assert.equal(impliedRevertRate(fixed({ comparisonRate: null })), null);
  assert.equal(impliedRevertRate(row({ rate: 6.5, comparisonRate: 6.6 })), null); // a variable rate
  assert.equal(impliedRevertRate(fixed({ comparisonRate: 1 })), null); // no revert rate gets there
});

test("estimateRevertRate gives the range over the lender's fixed products for the loan", () => {
  const fixed = (brand, productId, fixedMonths, rate, revert, extra = {}) =>
    row({ brand, productId, type: "FIXED", fixedMonths, rate, comparisonRate: comparisonRate(rate, revert, fixedMonths), ...extra });
  const rows = [
    fixed("Westpac", "basic", 12, 6.7, 8.5),
    fixed("Westpac", "basic", 36, 6.9, 8.5),
    fixed("Westpac", "package", 24, 6.6, 7.4),
    fixed("Westpac", "inv", 24, 6.9, 9.0, { purpose: "INV" }),
    fixed("Westpac", "broken", 24, 6.6, 18), // a comparison rate nobody would publish
    fixed("Other", "o", 24, 6.5, 6.9),
    row({ brand: "Westpac", rate: 6.4, comparisonRate: 6.45 }),
  ];
  const loan = { ...profile, lender: "Westpac", rate: 6.1, balance: 500000 };
  assert.deepEqual(estimateRevertRate(rows, loan), { low: 7.4, high: 8.5, count: 3 });
  assert.deepEqual(estimateRevertRate(rows, { ...loan, purpose: "INV" }), { low: 9, high: 9, count: 1 });
  assert.equal(estimateRevertRate(rows, { ...loan, lender: "Nobody" }), null);
  assert.equal(estimateRevertRate(rows, { ...loan, lender: null }), null);
  // Fees come from the data's fee map, by product.
  const withFee = estimateRevertRate(rows, loan, { [feeKey(rows[2])]: { upfront: 0, annual: 395 } });
  assert.ok(withFee.low < 7.4);
  assert.equal(withFee.high, 8.5);
});

test("scanBook prices a fixed rate that is ending against the rate it would roll to", () => {
  const today = new Date(2027, 0, 15);
  const rows = [
    row({ brand: "Westpac", productId: "v", rate: 6.5 }),
    row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths: 24, rate: 6.7, comparisonRate: comparisonRate(6.7, 8.2, 24) }),
    row({ brand: "Cheap Bank", productId: "c", rate: 6.1 }),
  ];
  const brands = ["Westpac", "Cheap Bank"];
  const base = { balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01" };
  const out = scanBook(
    [
      { ...base, client: "rolls high", lender: "Westpac", rate: "5.9" },
      { ...base, client: "no estimate", lender: "Cheap Bank", rate: "5.9" },
    ],
    rows,
    brands,
    { today, switchCost: 800 },
  );
  const by = Object.fromEntries(out.map((r) => [r.loan.client, r]));
  const high = by["rolls high"];
  assert.equal(high.status, "expiring");
  assert.deepEqual(high.revert, { low: 8.2, high: 8.2, count: 1 });
  assert.equal(high.target.row.productId, "v");
  assert.ok(Math.abs(high.target.gap - 1.7) < 1e-9); // 8.20% it would roll to, 6.50% to ask for
  assert.ok(high.annual > 6000);
  assert.equal(high.target.net.upfront, 0); // staying with the lender
  assert.match(high.note, /est\. to roll to 8\.20% \(from Westpac's comparison rates\); lowest elsewhere: 6\.10% at Cheap Bank/);
  // No fixed products to read a revert rate from: a target, but no saving.
  assert.equal(by["no estimate"].revert, null);
  assert.equal(by["no estimate"].annual, 0);
  assert.equal(by["no estimate"].target.row.brand, "Cheap Bank");
});

test("a broker-lodged loan only counts cashbacks open to it", () => {
  const mixed = { min: 2000, max: 3000, info: [], open: { min: 2500, max: 2500 } };
  const direct = { min: 2000, max: 3000, info: [], open: null };
  const old = { min: 2000, max: 3000, info: [] }; // data built before channels were read
  assert.equal(cashbackAmount(mixed), 2000);
  assert.equal(cashbackAmount(mixed, "broker"), 2500);
  assert.equal(cashbackAmount(direct, "direct"), 2000);
  assert.equal(cashbackAmount(direct, "broker"), 0);
  assert.equal(cashbackAmount(old, "broker"), 2000);
  assert.equal(cashbackAmount(undefined, "broker"), 0);

  const rows = [row({ brand: "Other", productId: "o", rate: 6.2 })];
  const cashback = { [feeKey(rows[0])]: direct };
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac" };
  assert.equal(checkLoan(rows, loan, { cashback }).best.net.cashback, 2000);
  assert.equal(checkLoan(rows, loan, { cashback, cashbackChannel: "broker" }).best.net.cashback, 0);
  const base = { client: "a", lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const scan = (cashbackChannel) => scanBook([base], rows, ["Other"], { cashback, cashbackChannel })[0].target.net.cashback;
  assert.equal(scan("direct"), 2000);
  assert.equal(scan("broker"), 0);
});

test("checkFixedLoan prices leaving a fixed loan today", () => {
  const rows = [
    row({ brand: "Westpac", productId: "v", rate: 6.9 }),
    row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths: 24, rate: 6.5, comparisonRate: comparisonRate(6.5, 8.0, 24) }),
    row({ brand: "Other", productId: "o", rate: 6.0 }),
  ];
  const loan = { ...profile, lender: "Westpac", rate: 7.0, balance: 500000, years: 25 };
  const days = 731; // two years
  const months = days / (365.25 / 12);
  const got = checkFixedLoan(rows, loan, days, { switchCost: 800, fees: { [feeKey(rows[2])]: { upfront: 400, annual: 0 } } });
  assert.ok(Math.abs(got.monthsLeft - months) < 1e-9);
  assert.equal(got.breaking.rate, 6.5);
  assert.ok(Math.abs(got.breaking.cost - 0.005 * 500000 * (months / 12)) < 1e-6);
  assert.deepEqual(got.revert, { low: 8, high: 8, count: 1 });
  assert.deepEqual(got.offers.map((o) => o.row.brand), ["Other", "Westpac"]);
  // Another lender: break cost, its set-up fee and the cost of moving.
  assert.ok(Math.abs(got.best.net.upfront - (got.breaking.cost + 400 + 800)) < 1e-6);
  assert.ok(Math.abs(got.best.termNet - (got.best.net.netMonthly * months - got.best.net.upfront)) < 1e-6);
  assert.ok(Math.abs(got.best.net.firstYear - (got.best.net.netMonthly * 12 - got.best.net.upfront)) < 1e-6);
  // The same lender's variable rate: the break cost alone.
  assert.ok(Math.abs(got.atLender.net.upfront - got.breaking.cost) < 1e-6);
  assert.ok(got.atLender.termNet < 0); // 0.1% lower does not repay a 0.5% break cost

  // Five months left: the first year is only those five months.
  const short = checkFixedLoan(rows, loan, 152, { switchCost: 800 });
  assert.ok(Math.abs(short.best.net.firstYear - short.best.termNet) < 1e-9);
  // No lender chosen: no estimates, and the offers are priced without a break cost.
  const unknown = checkFixedLoan(rows, { ...loan, lender: null }, days, { switchCost: 800 });
  assert.equal(unknown.breaking, null);
  assert.equal(unknown.revert, null);
  assert.equal(unknown.atLender, null);
  assert.equal(unknown.best.net.upfront, 800);
  assert.equal(termLabel(24), "2-year");
  assert.equal(termLabel(18), "18-month");
  const offer = { net: { netMonthly: 100, upfront: 500, cashback: 200 } };
  assert.equal(overFixedTerm(offer, 6).termNet, 300);
  assert.equal(overFixedTerm(offer, 6).net.firstYear, 300);
  assert.equal(overFixedTerm(offer, 30).net.firstYear, 900);
  assert.equal(overFixedTerm(offer, 30).termNet, 2700);
});

test("a cashback is the largest tier the loan fits", () => {
  const offer = {
    min: 2000, max: 3000, info: [], open: { min: 2000, max: 2500 },
    tiers: [
      { amount: 2000, minLoan: 250000, maxLvr: 80 },
      { amount: 2500, minLoan: 500000, maxLvr: 80 },
      { amount: 3000, minLoan: 500000, maxLoan: 999999, direct: true },
    ],
  };
  const loan = (balance, lvr = 70) => ({ balance, lvr });
  assert.equal(cashbackAmount(offer, "direct", loan(200000)), 0); // too small for any tier
  assert.equal(cashbackAmount(offer, "direct", loan(300000)), 2000);
  assert.equal(cashbackAmount(offer, "direct", loan(600000)), 3000);
  assert.equal(cashbackAmount(offer, "broker", loan(600000)), 2500); // the direct-only tier is out
  assert.equal(cashbackAmount(offer, "direct", loan(1200000)), 2500); // past the direct tier's ceiling
  assert.equal(cashbackAmount(offer, "broker", loan(600000, 85)), 0); // over the LVR limit
  assert.equal(cashbackAmount(offer, "direct", loan(600000, 85)), 3000); // that tier states no LVR
  assert.equal(cashbackAmount(offer, "broker", loan(600000, null)), 2500); // unknown LVR passes
  assert.equal(cashbackAmount(offer, "broker", loan(600000, NaN)), 2500);
  // No loan to place, or data from before tiers were read: the low end, as before.
  assert.equal(cashbackAmount(offer, "broker"), 2000);
  assert.equal(cashbackAmount({ min: 2000, max: 3000, info: [], open: null }, "direct", loan(600000)), 2000);

  const rows = [row({ brand: "Other", productId: "o", rate: 6.2 })];
  const cashback = { [feeKey(rows[0])]: offer };
  const check = (balance, cashbackChannel) =>
    checkLoan(rows, { ...profile, rate: 7.0, years: 25, lender: "Westpac", balance }, { cashback, cashbackChannel }).best.net.cashback;
  assert.equal(check(300000, "broker"), 2000);
  assert.equal(check(600000, "broker"), 2500);
  assert.equal(check(600000, "direct"), 3000);
  assert.equal(check(200000, "direct"), 0);
  const base = { lender: "", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const scan = scanBook(
    [{ ...base, client: "small", balance: "200000" }, { ...base, client: "large", balance: "600000" }],
    rows,
    ["Other"],
    { cashback, cashbackChannel: "broker" },
  );
  assert.deepEqual(Object.fromEntries(scan.map((r) => [r.loan.client, r.target.net.cashback])), { small: 0, large: 2500 });
});

test("a cashback tier whose offer has closed is not counted", () => {
  const closing = { amount: 3000, minLoan: 500000, until: "2027-02-28" };
  const offer = { min: 2000, max: 3000, info: [], open: { min: 2000, max: 3000 }, tiers: [{ amount: 2000 }, closing] };
  const loan = { balance: 600000, lvr: 70 };
  const lastDay = new Date(2027, 1, 28, 23, 0);
  const dayAfter = new Date(2027, 2, 1, 1, 0);
  assert.equal(tierClosed(closing, lastDay), false);
  assert.equal(tierClosed(closing, dayAfter), true);
  assert.equal(tierClosed(closing, null), false);
  assert.equal(tierClosed({ amount: 2000 }, dayAfter), false);
  assert.equal(cashbackTier(offer, "direct", loan, lastDay), closing);
  assert.equal(cashbackTier(offer, "direct", loan, dayAfter).amount, 2000);
  assert.equal(cashbackAmount(offer, "broker", loan, lastDay), 3000);
  assert.equal(cashbackAmount(offer, "broker", loan, dayAfter), 2000);
  assert.equal(cashbackAmount(offer, "broker", loan), 3000); // no date to judge by
  assert.equal(cashbackTier({ min: 2000, max: 2000, info: [] }, "direct", loan, lastDay), null); // no tiers in old data
  assert.equal(cashbackTier(offer, "direct", null, lastDay), null);
  assert.equal(cashbackAmount({ ...offer, tiers: [closing] }, "direct", loan, dayAfter), 0);

  const rows = [row({ brand: "Other", productId: "o", rate: 6.2 })];
  const cashback = { [feeKey(rows[0])]: offer };
  const check = (today) =>
    checkLoan(rows, { ...profile, rate: 7.0, years: 25, lender: "Westpac", balance: 600000 }, { cashback, today }).best.net.cashback;
  assert.equal(check(lastDay), 3000);
  assert.equal(check(dayAfter), 2000);
  const base = { client: "a", lender: "", balance: "600000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const scan = (today) => scanBook([base], rows, ["Other"], { cashback, today })[0].target.net.cashback;
  assert.equal(scan(lastDay), 3000);
  assert.equal(scan(dayAfter), 2000);
});

test("a counted cashback says what goes back if the loan leaves early", () => {
  assert.equal(repayText({ months: 12, share: 0.5 }), "50% repayable if the loan closes within 12 months");
  assert.equal(repayText({ months: 24 }), "repayable if the loan closes within 24 months");
  assert.equal(repayText({ months: 1, share: 1 }), "repayable if the loan closes within 1 month");

  const repay = { months: 12, share: 0.5 };
  const rows = [row({ brand: "Other", productId: "o", rate: 6.2 }), row({ brand: "Plain", productId: "p", rate: 6.3 })];
  const cashback = {
    [feeKey(rows[0])]: { min: 2000, max: 2000, info: [], open: { min: 2000, max: 2000 }, tiers: [{ amount: 2000, minLoan: 250000, repay }] },
    [feeKey(rows[1])]: { min: 1000, max: 1000, info: [], open: { min: 1000, max: 1000 }, tiers: [{ amount: 1000 }] },
  };
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac", balance: 500000 };
  const counted = checkLoan(rows, loan, { cashback });
  assert.deepEqual(counted.offers.map((o) => o.repay), [repay, null]);
  assert.equal(checkLoan(rows, loan).best.repay, null); // not counted, nothing at stake
  assert.equal(checkLoan(rows, { ...loan, balance: 200000 }, { cashback }).best.repay, null); // too small for the tier

  const base = { client: "a", lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const [flagged] = scanBook([base], rows, ["Other", "Plain"], { cashback });
  assert.equal(flagged.status, "refinance");
  assert.match(flagged.note, /cashback 50% repayable if the loan closes within 12 months/);
  assert.doesNotMatch(scanBook([base], rows, ["Other", "Plain"])[0].note ?? "", /repayable/);
});

test("a move inside one banking group earns no cashback", () => {
  assert.equal(lenderGroup("BankSA"), "Westpac Group");
  assert.equal(lenderGroup("IMB Bank"), null);
  assert.ok(sameGroup("ME Bank - ME Go", "Bank of Queensland Limited"));
  assert.ok(sameGroup("Greater Bank", "Newcastle Permanent"));
  assert.ok(sameGroup("IMB Bank", "IMB Bank"));
  assert.ok(!sameGroup("IMB Bank", "Hume Bank")); // two brands on their own are not a group
  assert.ok(!sameGroup("Westpac", "CommBank"));
  assert.ok(!sameGroup("", "Westpac"));
  assert.ok(!sameGroup("Westpac", null));

  const rows = [
    row({ brand: "ME Bank - ME Go", productId: "me", rate: 6.2 }),
    row({ brand: "Bank of Queensland Limited", productId: "boq", rate: 6.95 }),
  ];
  const cashback = { [feeKey(rows[0])]: { min: 3000, max: 3000, info: [], open: { min: 3000, max: 3000 }, tiers: [{ amount: 3000 }] } };
  const loan = { ...profile, rate: 7.0, years: 25, balance: 500000 };

  const outside = checkLoan(rows, { ...loan, lender: "Westpac" }, { cashback, switchCost: 800 });
  assert.equal(outside.best.net.cashback, 3000);
  assert.equal(outside.best.group, null);

  const inside = checkLoan(rows, { ...loan, lender: "Bank of Queensland Limited" }, { cashback, switchCost: 800 });
  assert.equal(inside.best.row.brand, "ME Bank - ME Go");
  assert.equal(inside.best.group, "BOQ Group");
  assert.equal(inside.best.net.cashback, 0);
  assert.equal(inside.best.net.upfront, 800); // still a refinance: the switching cost stays
  assert.equal(inside.best.net.firstYear, outside.best.net.firstYear - 3000);
  assert.equal(inside.atLender.group, null); // the lender itself is a reprice, not a group move

  const base = { client: "a", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const names = ["ME Bank - ME Go", "Bank of Queensland Limited", "Westpac"];
  const [moved] = scanBook([{ ...base, lender: "BOQ" }], rows, names, { cashback });
  assert.equal(moved.status, "refinance");
  assert.match(moved.note, /same banking group as the current lender \(BOQ Group\): no cashback counted/);
  assert.doesNotMatch(scanBook([{ ...base, lender: "Westpac" }], rows, names, { cashback })[0].note ?? "", /banking group/);
  // Not counting cashbacks at all: nothing was lost, so nothing to say.
  assert.doesNotMatch(scanBook([{ ...base, lender: "BOQ" }], rows, names)[0].note ?? "", /banking group/);
});

test("a revert rate from the client's contract replaces the estimate", () => {
  const today = new Date(2027, 0, 15);
  const rows = [
    row({ brand: "Westpac", productId: "v", rate: 6.5 }),
    row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths: 24, rate: 6.7, comparisonRate: comparisonRate(6.7, 8.2, 24) }),
    row({ brand: "Cheap Bank", productId: "c", rate: 6.1 }),
  ];
  const loan = { ...profile, lender: "Westpac", rate: 5.9, years: 25 };
  assert.deepEqual(rollRate(rows, loan), { low: 8.2, high: 8.2, count: 1 });
  assert.deepEqual(rollRate(rows, { ...loan, revertRate: 7.49 }), { low: 7.49, high: 7.49, count: 0, contract: true });
  assert.deepEqual(rollRate(rows, { ...loan, lender: null, revertRate: 7.49 }), { low: 7.49, high: 7.49, count: 0, contract: true });
  assert.equal(rollRate(rows, { ...loan, lender: null, revertRate: null }), null);
  assert.equal(checkFixedLoan(rows, { ...loan, revertRate: 7.49 }, 400).revert.contract, true);

  const brands = ["Westpac", "Cheap Bank"];
  const base = { balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9" };
  const out = scanBook(
    [
      { ...base, client: "contract", lender: "Westpac", revert_rate: "7.49%" },
      { ...base, client: "estimate", lender: "Westpac", revert_rate: "" },
      { ...base, client: "elsewhere", lender: "Some Credit Union", revert_rate: "7.9" },
      { ...base, client: "typo", lender: "Westpac", revert_rate: "0.0749" },
      { ...base, client: "words", lender: "Westpac", revert_rate: "SVR less 1%" },
    ],
    rows,
    brands,
    { today, switchCost: 800 },
  );
  const by = Object.fromEntries(out.map((r) => [r.loan.client, r]));
  assert.equal(by.contract.status, "expiring");
  assert.equal(by.contract.revert.contract, true);
  assert.ok(Math.abs(by.contract.target.gap - 0.99) < 1e-9); // 7.49% in the contract, 6.50% to ask for
  assert.match(by.contract.note, /rolls to 7\.49% \(contract\)/);
  assert.doesNotMatch(by.contract.note, /est\. to roll/);
  assert.ok(by.contract.annual < by.estimate.annual); // the estimate was 8.20%
  assert.match(by.estimate.note, /est\. to roll to 8\.20%/);
  // A lender with no published rates: no estimate was possible, the contract rate still prices it.
  assert.equal(by.elsewhere.status, "expiring");
  assert.equal(by.elsewhere.target.row.brand, "Cheap Bank");
  assert.ok(Math.abs(by.elsewhere.target.gap - 1.8) < 1e-9);
  assert.ok(by.elsewhere.annual > 0);
  assert.equal(by.typo.status, "error");
  assert.match(by.typo.note, /revert_rate/);
  // A margin with no reference rate is not an error: the estimate stands, and the note asks for the rate.
  assert.equal(by.words.status, "expiring");
  assert.equal(by.words.revert.contract, undefined);
  assert.match(by.words.note, /contract gives 1\.00 below the reference rate: add a reference_rate, or list the lender's reference rate, to use it; est\. to roll to 8\.20%/);

  // A variable loan ignores the column; CRM headers for it are recognised.
  assert.equal(toLoan({ ...base, fixed_until: "", revert_rate: "7.49" }, brands).revertRate, 7.49);
  assert.equal(toLoan({ ...base, fixed_until: "" }, brands).revertRate, null);
  const [exported] = parseCsv("Client,Interest Rate,Rollover Rate\nA,6.1,7.49\n");
  const mapping = mapColumns(Object.keys(exported));
  assert.equal(mapping.revert_rate, "rollover_rate");
  assert.equal(mapping.rate, "interest_rate");
});

test("a cashback that has to settle in time is not counted for a move that settles later", () => {
  assert.equal(settleText({ days: 120 }), "must settle within 120 days of applying");
  assert.equal(settleText({ by: "2027-04-30" }), "must settle by 2027-04-30");
  assert.equal(settleText({ days: 90, by: "2027-05-31" }), "must settle within 90 days of applying and by 2027-05-31");

  const windowed = { amount: 2000, until: "2027-02-28", settle: { days: 120 } };
  const dated = { amount: 2000, settle: { by: "2027-04-30" } };
  assert.equal(lastSettlement(windowed), parseDate("2027-02-28") + 120); // 28 June 2027
  assert.equal(isoDay(lastSettlement(windowed)), "2027-06-28");
  assert.equal(lastSettlement(dated), parseDate("2027-04-30"));
  assert.equal(lastSettlement({ amount: 2000, settle: { days: 120 } }), null); // apply any time, so no last day
  assert.equal(lastSettlement({ amount: 2000, until: "2027-02-28" }), null);
  assert.equal(lastSettlement({ amount: 2000, until: "2027-02-28", settle: { days: 120, by: "2027-05-31" } }), parseDate("2027-05-31"));
  assert.ok(!tierClosed(dated, new Date(2027, 3, 30)));
  assert.ok(tierClosed(dated, new Date(2027, 4, 1)));

  const offer = { min: 2000, max: 2000, info: [], open: { min: 2000, max: 2000 }, tiers: [windowed] };
  const loan = { ...profile, rate: 7.0, years: 25, balance: 500000 };
  const today = new Date(2027, 0, 15);
  assert.equal(cashbackAmount(offer, "broker", loan, today), 2000);
  assert.equal(cashbackAmount(offer, "broker", loan, today, parseDate("2027-06-28")), 2000);
  assert.equal(cashbackAmount(offer, "broker", loan, today, parseDate("2027-06-29")), 0);

  // The book: a fixed rate ending inside the window moves when it ends.
  const rows = [row({ brand: "Other", productId: "o", rate: 6.2 })];
  const cashback = { [feeKey(rows[0])]: offer };
  const base = { client: "a", lender: "", balance: "500000", rate: "5.9", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const scan = (fixed_until, options = {}) =>
    scanBook([{ ...base, fixed_until, revert_rate: "7.4" }], rows, ["Other"], { cashback, today, switchCost: 800, fixedWindowDays: 200, ...options })[0];
  const inTime = scan("2027-06-20");
  assert.equal(inTime.status, "expiring");
  assert.equal(inTime.target.net.cashback, 2000);
  assert.doesNotMatch(inTime.note, /must settle/);
  const tooLate = scan("2027-07-10");
  assert.equal(tooLate.status, "expiring");
  assert.equal(tooLate.target.net.cashback, 0);
  assert.match(tooLate.note, /cashback at Other not counted: it must settle by 2027-06-28, before the fixed term ends/);
  // Cashbacks not counted at all: nothing to say.
  assert.doesNotMatch(scan("2027-07-10", { cashback: null }).note, /must settle/);
  // A variable loan moves now.
  assert.equal(scanBook([{ ...base, rate: "7" }], rows, ["Other"], { cashback, today })[0].target.net.cashback, 2000);
});

test("a repayable cashback is counted without the part that goes back when the loan will leave early", () => {
  const half = { months: 12, share: 0.5 };
  const rows = [
    row({ brand: "Half", productId: "h", rate: 6.2 }),
    row({ brand: "All", productId: "a", rate: 6.25 }),
    row({ brand: "Plain", productId: "p", rate: 6.3 }),
  ];
  const offer = (tier) => ({ min: tier.amount, max: tier.amount, info: [], open: { min: tier.amount, max: tier.amount }, tiers: [tier] });
  const cashback = {
    [feeKey(rows[0])]: offer({ amount: 2000, repay: half }),
    [feeKey(rows[1])]: offer({ amount: 3000, repay: { months: 24 } }), // no share stated: all of it
    [feeKey(rows[2])]: offer({ amount: 1000 }),
  };
  const loan = { ...profile, rate: 7.0, years: 25, lender: "Westpac", balance: 500000 };
  const check = (stayMonths) => checkLoan(rows, loan, { cashback, stayMonths }).offers.map((o) => [o.net.cashback, o.repaid]);
  // Not known: nothing is taken off, as before.
  assert.deepEqual(check(null), [[2000, 0], [3000, 0], [1000, 0]]);
  assert.deepEqual(checkLoan(rows, loan, { cashback }).offers.map((o) => o.repaid), [0, 0, 0]);
  assert.deepEqual(check(6), [[1000, 1000], [0, 3000], [1000, 0]]);
  assert.deepEqual(check(12), [[2000, 0], [0, 3000], [1000, 0]]); // 12 months is not "within 12 months"
  assert.deepEqual(check(24), [[2000, 0], [3000, 0], [1000, 0]]);
  // The clause is still reported when the whole cashback was left out.
  const gone = checkLoan(rows, loan, { cashback, stayMonths: 6 }).offers[1];
  assert.deepEqual(gone.repay, { months: 24 });
  const kept = checkLoan(rows, loan, { cashback }).best;
  const less = checkLoan(rows, loan, { cashback, stayMonths: 6 }).best;
  assert.equal(less.net.firstYear, kept.net.firstYear - 1000);
  // Cashbacks not counted: nothing to take off.
  assert.equal(checkLoan(rows, loan, { stayMonths: 6 }).best.repaid, 0);

  const base = { client: "a", lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const names = ["Half", "All", "Plain"];
  const [short] = scanBook([base], rows, names, { cashback, stayMonths: 6 });
  assert.equal(short.target.net.cashback, 1000);
  assert.match(short.note, /\$1,000 of the cashback not counted: 50% repayable if the loan closes within 12 months/);
  const [long] = scanBook([base], rows, names, { cashback, stayMonths: 36 });
  assert.equal(long.target.net.cashback, 2000);
  assert.match(long.note, /cashback 50% repayable if the loan closes within 12 months/);
  assert.doesNotMatch(long.note, /not counted/);
});

test("a revert rate written as a margin off the reference rate", () => {
  assert.deepEqual(readRevert("7.49"), { rate: 7.49 });
  assert.deepEqual(readRevert(" 7.49% p.a. "), { rate: 7.49 });
  assert.deepEqual(readRevert("8.77% less 1.20%"), { rate: 7.57, reference: 8.77, margin: 1.2 });
  assert.deepEqual(readRevert("SVR 8.77 - 1.2"), { rate: 7.57, reference: 8.77, margin: 1.2 });
  assert.deepEqual(readRevert("SVR (currently 8.77% p.a.) less a discount of 1.20% p.a."), { rate: 7.57, reference: 8.77, margin: 1.2 });
  assert.deepEqual(readRevert("1.20% off the SVR of 8.77%"), { rate: 7.57, reference: 8.77, margin: 1.2 });
  assert.deepEqual(readRevert("Reference rate 8.50 plus 0.25"), { rate: 8.75, reference: 8.5, margin: -0.25 });
  // The figure with the margin as a remark: the figure is the rate.
  assert.deepEqual(readRevert("7.57 (SVR less 1.20)"), { rate: 7.57, margin: 1.2 });
  // A margin alone needs the reference rate.
  assert.deepEqual(readRevert("SVR less 1.20%"), { margin: 1.2 });
  assert.deepEqual(readRevert("-1.2"), { margin: 1.2 });
  assert.deepEqual(readRevert("SVR + 0.3"), { margin: -0.3 });
  assert.deepEqual(readRevert("SVR less 1.20%", 8.77), { rate: 7.57, reference: 8.77, margin: 1.2 });
  assert.deepEqual(readRevert("7.49", 8.77), { rate: 7.49 }); // a figure wins over the reference
  for (const unread of ["", "   ", "standard variable", "7.49 = 8.69 - 1.20", "8.77 plus 0.2 less 1.2"]) assert.equal(readRevert(unread), null);
  assert.equal(marginText(8.77, 1.2), "8.77% less 1.20");
  assert.equal(marginText(8.5, -0.25), "8.50% plus 0.25");

  const today = new Date(2027, 0, 15);
  const rows = [
    row({ brand: "Westpac", productId: "v", rate: 6.5 }),
    row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths: 24, rate: 6.7, comparisonRate: comparisonRate(6.7, 8.2, 24) }),
  ];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9" };
  const out = scanBook(
    [
      { ...base, client: "both", revert_rate: "8.77 less 1.20" },
      { ...base, client: "column", revert_rate: "SVR less 1.20%", reference_rate: "8.77%" },
      { ...base, client: "figure", revert_rate: "7.49", reference_rate: "8.77" },
      { ...base, client: "margin only", revert_rate: "SVR less 1.20%" },
      { ...base, client: "unread", revert_rate: "ask the bank" },
      { ...base, client: "bad reference", revert_rate: "SVR less 1.20%", reference_rate: "0.0877" },
      { ...base, client: "too low", revert_rate: "1.5 less 1.2" },
    ],
    rows,
    ["Westpac"],
    { today },
  );
  const by = Object.fromEntries(out.map((r) => [r.loan.client, r]));
  for (const name of ["both", "column"]) {
    assert.equal(by[name].status, "expiring");
    assert.deepEqual(by[name].revert, { low: 7.57, high: 7.57, count: 0, contract: true, reference: 8.77, margin: 1.2 });
    assert.ok(Math.abs(by[name].target.gap - 1.07) < 1e-9); // 7.57% it rolls to, 6.50% to ask for
    assert.match(by[name].note, /rolls to 7\.57% \(contract: 8\.77% less 1\.20\)/);
  }
  assert.deepEqual(by.figure.revert, { low: 7.49, high: 7.49, count: 0, contract: true });
  assert.match(by.figure.note, /rolls to 7\.49% \(contract\)/);
  assert.deepEqual(by["margin only"].revert, { low: 8.2, high: 8.2, count: 1 });
  assert.match(by["margin only"].note, /contract gives 1\.20 below the reference rate/);
  assert.equal(by.unread.status, "error");
  assert.match(by.unread.note, /revert_rate/);
  assert.equal(by["bad reference"].status, "error");
  assert.match(by["bad reference"].note, /reference_rate/);
  assert.equal(by["too low"].status, "error");

  const [exported] = parseCsv("Client,Revert Rate,SVR\nA,SVR less 1.2,8.77\n");
  const mapping = mapColumns(Object.keys(exported));
  assert.equal(mapping.revert_rate, "revert_rate");
  assert.equal(mapping.reference_rate, "svr");
});

test("a margin alone takes the lender's reference rate from the user's table", () => {
  const references = {
    Westpac: { OO_PI: 8.77, INV_IO: 9.6, updated: "2026-12-15" },
    "Old Entry": { OO_PI: 8.1 },
    Typo: { OO_PI: 0.0877 },
  };
  const loan = { lender: "Westpac", purpose: "OO", repayment: "PI" };
  assert.deepEqual(referenceFor(references, loan), { rate: 8.77, updated: "2026-12-15" });
  assert.deepEqual(referenceFor(references, { ...loan, purpose: "INV", repayment: "IO" }), { rate: 9.6, updated: "2026-12-15" });
  assert.equal(referenceFor(references, { ...loan, repayment: "IO" }), null); // another kind's rate is not borrowed
  assert.deepEqual(referenceFor(references, { ...loan, lender: "Old Entry" }), { rate: 8.1, updated: null });
  assert.equal(referenceFor(references, { ...loan, lender: "Typo" }), null);
  assert.equal(referenceFor(references, { ...loan, lender: "CommBank" }), null);
  assert.equal(referenceFor(references, { ...loan, lender: null }), null);
  assert.equal(referenceFor(null, loan), null);

  const options = { loan, references };
  assert.deepEqual(contractRevert("SVR less 1.20%", options), { rate: 7.57, reference: 8.77, margin: 1.2, listed: "2026-12-15" });
  assert.deepEqual(contractRevert("SVR less 1.20%", { loan: { ...loan, lender: "Old Entry" }, references }), {
    rate: 6.9, reference: 8.1, margin: 1.2, listed: true,
  });
  // What the row itself says wins over the table.
  assert.deepEqual(contractRevert("SVR less 1.20%", { ...options, reference: 8.5 }), { rate: 7.3, reference: 8.5, margin: 1.2 });
  assert.deepEqual(contractRevert("8.50 less 1.20", options), { rate: 7.3, reference: 8.5, margin: 1.2 });
  assert.deepEqual(contractRevert("7.49", options), { rate: 7.49 });
  assert.deepEqual(contractRevert("SVR less 1.20%", { loan: { ...loan, lender: "CommBank" }, references }), { margin: 1.2 });
  assert.equal(contractRevert("", options), null);

  const today = new Date(2027, 0, 15);
  const rows = [
    row({ brand: "Westpac", productId: "v", rate: 6.5 }),
    row({ brand: "Westpac", productId: "f", type: "FIXED", fixedMonths: 24, rate: 6.7, comparisonRate: comparisonRate(6.7, 8.2, 24) }),
  ];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9" };
  const records = [
    { ...base, client: "margin", revert_rate: "SVR less 1.20%" },
    { ...base, client: "other kind", revert_rate: "SVR less 1.20%", repayment: "IO" },
  ];
  const by = Object.fromEntries(scanBook(records, rows, ["Westpac"], { today, references }).map((r) => [r.loan.client, r]));
  assert.deepEqual(by.margin.revert, { low: 7.57, high: 7.57, count: 0, contract: true, reference: 8.77, margin: 1.2, listed: "2026-12-15" });
  assert.match(by.margin.note, /rolls to 7\.57% \(contract: 8\.77% less 1\.20, reference rate listed 2026-12-15\)/);
  assert.equal(by["other kind"].revert?.contract, undefined);
  assert.match(by["other kind"].note, /contract gives 1\.20 below the reference rate/);
  // Without the table the same row falls back to the estimate.
  assert.deepEqual(scanBook(records, rows, ["Westpac"], { today })[0].revert, { low: 8.2, high: 8.2, count: 1 });
  assert.equal(toLoan(records[0], ["Westpac"], references).revertListed, "2026-12-15");
  assert.equal(toLoan(records[0], ["Westpac"]).revertListed, null);
});

test("a client's own expected stay wins over the figure for the whole book", () => {
  assert.equal(readStay("6"), 6);
  assert.equal(readStay(" 6 months "), 6);
  assert.equal(readStay("18m"), 18);
  assert.equal(readStay("2 years"), 24);
  assert.equal(readStay("1.5 yrs"), 18);
  assert.equal(readStay("0"), 0);
  assert.equal(readStay(""), null);
  assert.equal(readStay(undefined), null);
  for (const unread of ["soon", "6-12", "selling in March", "-3"]) assert.ok(Number.isNaN(readStay(unread)));

  const rows = [row({ brand: "Half", productId: "h", rate: 6.2 })];
  const cashback = {
    [feeKey(rows[0])]: { min: 2000, max: 2000, info: [], open: { min: 2000, max: 2000 }, tiers: [{ amount: 2000, repay: { months: 12, share: 0.5 } }] },
  };
  const base = { lender: "", balance: "500000", rate: "7", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI" };
  const records = [
    { ...base, client: "selling", stay_months: "6" },
    { ...base, client: "staying", stay_months: "3 years" },
    { ...base, client: "unsaid", stay_months: "" },
    { ...base, client: "no column" },
    { ...base, client: "unread", stay_months: "soon" },
  ];
  const counted = (options) =>
    Object.fromEntries(scanBook(records, rows, ["Half"], { cashback, ...options }).map((r) => [r.loan.client, r.target?.net.cashback ?? r.status]));
  // No figure for the book: only the client who said so loses the repayable half.
  assert.deepEqual(counted({}), { selling: 1000, staying: 2000, unsaid: 2000, "no column": 2000, unread: "error" });
  // A figure for the book: it applies to the clients the file says nothing about.
  assert.deepEqual(counted({ stayMonths: 6 }), { selling: 1000, staying: 2000, unsaid: 1000, "no column": 1000, unread: "error" });
  assert.deepEqual(counted({ stayMonths: 24 }), { selling: 1000, staying: 2000, unsaid: 2000, "no column": 2000, unread: "error" });
  const [selling, , , , unread] = scanBook(records, rows, ["Half"], { cashback });
  assert.match(selling.note, /\$1,000 of the cashback not counted/);
  assert.match(unread.note, /stay_months/);

  const [exported] = parseCsv("Client,Expected Stay\nA,6\n");
  assert.equal(mapColumns(Object.keys(exported)).stay_months, "expected_stay");
});

test("the shared reference rates stand in where the user's own table has none", () => {
  const own = { Westpac: { OO_PI: 8.77, updated: "2026-12-15" } };
  const shared = {
    Westpac: { OO_PI: 8.5, INV_IO: 9.6, updated: "2026-11-01", source: "https://example.com/rates" },
    CommBank: { OO_PI: 8.9, updated: null },
  };
  const loan = { lender: "Westpac", purpose: "OO", repayment: "PI" };
  assert.deepEqual(referenceFor(own, loan, shared), { rate: 8.77, updated: "2026-12-15" }); // the user's own wins
  assert.deepEqual(referenceFor(own, { ...loan, purpose: "INV", repayment: "IO" }, shared), { rate: 9.6, updated: "2026-11-01", shared: true });
  assert.deepEqual(referenceFor(null, loan, shared), { rate: 8.5, updated: "2026-11-01", shared: true });
  assert.deepEqual(referenceFor(own, { ...loan, lender: "CommBank" }, shared), { rate: 8.9, updated: null, shared: true });
  assert.equal(referenceFor(own, { ...loan, repayment: "IO" }, shared), null);
  assert.deepEqual(referenceFor(own, loan), { rate: 8.77, updated: "2026-12-15" }); // no shared table: as before

  assert.deepEqual(contractRevert("SVR less 1.20%", { loan: { ...loan, purpose: "INV", repayment: "IO" }, references: own, shared }), {
    rate: 8.4, reference: 9.6, margin: 1.2, listed: "2026-11-01", shared: true,
  });
  assert.deepEqual(contractRevert("SVR less 1.20%", { loan: { ...loan, lender: "CommBank" }, shared }), {
    rate: 7.7, reference: 8.9, margin: 1.2, listed: true, shared: true,
  });
  assert.deepEqual(contractRevert("SVR less 1.20%", { loan, references: own, shared }), { rate: 7.57, reference: 8.77, margin: 1.2, listed: "2026-12-15" });

  const today = new Date(2027, 0, 15);
  const rows = [row({ brand: "Westpac", productId: "v", rate: 6.5 }), row({ brand: "CommBank", productId: "c", rate: 6.6 })];
  const base = { balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9", revert_rate: "SVR less 1.20%" };
  const records = [{ ...base, client: "own", lender: "Westpac" }, { ...base, client: "shared", lender: "CBA" }];
  const by = Object.fromEntries(
    scanBook(records, rows, ["Westpac", "CommBank"], { today, references: own, sharedReferences: shared }).map((r) => [r.loan.client, r]),
  );
  assert.match(by.own.note, /rolls to 7\.57% \(contract: 8\.77% less 1\.20, reference rate listed 2026-12-15\)/);
  assert.match(by.shared.note, /rolls to 7\.70% \(contract: 8\.90% less 1\.20, shared reference rate, no date: check it is current\)/);
  assert.equal(by.shared.revert.shared, true);
  assert.equal(by.own.revert.shared, undefined);
  const dated = scanBook([records[0]], rows, ["Westpac"], { today, sharedReferences: shared })[0];
  assert.match(dated.note, /rolls to 7\.30% \(contract: 8\.50% less 1\.20, shared reference rate of 2026-11-01, 75 days old: check it is current\)/);
});

test("a reference rate table is cleaned of what cannot be used", () => {
  const written = {
    Westpac: { OO_PI: 8.77, INV_IO: 9.6, updated: "2026-12-15", source: "https://example.com/rates" },
    "As text": { OO_PI: "8.77", updated: "2026-12-15" },
    "As fraction": { OO_PI: 0.0877, INV_PI: 9.1, updated: "15/12/2026" },
    Extra: { OO_PI: 8.1, updated: "2026-12-15", note: "from the app", source: "the branch" },
    Empty: { updated: "2026-12-15" },
    Undated: { OO_IO: 9.2 },
    Listed: [8.77],
  };
  assert.deepEqual(cleanReferences(written), {
    Westpac: { OO_PI: 8.77, INV_IO: 9.6, updated: "2026-12-15", source: "https://example.com/rates" },
    "As fraction": { INV_PI: 9.1, updated: null },
    Extra: { OO_PI: 8.1, updated: "2026-12-15" },
    Undated: { OO_IO: 9.2, updated: null },
  });
  for (const junk of [null, undefined, "x", 3, []]) assert.deepEqual(cleanReferences(junk), {});
});

test("an old reference rate is still used, and flagged", () => {
  const today = new Date(2027, 0, 15);
  assert.equal(REFERENCE_STALE_DAYS, 60);
  assert.equal(referenceAge("2027-01-15", today), 0);
  assert.equal(referenceAge("2026-12-15", today), 31);
  assert.equal(referenceAge(null, today), null);
  assert.equal(referenceAge("last week", today), null);
  assert.equal(staleText("2026-12-15", today), "");
  assert.equal(staleText("2026-11-16", today), ""); // 60 days: still inside
  assert.equal(staleText("2026-11-15", today), "61 days old: check it is current");
  assert.equal(staleText(null, today), "no date: check it is current");
  assert.equal(staleText("2026-12-15", today, 30), "31 days old: check it is current");

  const rows = [row({ brand: "Westpac", productId: "v", rate: 6.5 })];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9" };
  const margin = { ...base, client: "margin", revert_rate: "SVR less 1.20%" };
  const note = (options, rec = margin) => scanBook([rec], rows, ["Westpac"], { today, ...options })[0].note;
  const table = (updated) => ({ Westpac: { OO_PI: 8.77, updated } });
  assert.match(note({ references: table("2026-12-15") }), /reference rate listed 2026-12-15\)/);
  assert.match(note({ references: table("2026-10-01") }), /reference rate listed 2026-10-01, 106 days old: check it is current\)/);
  assert.match(note({ references: table(null) }), /reference rate listed, no date: check it is current\)/);
  assert.match(note({ sharedReferences: table("2026-10-01") }), /shared reference rate of 2026-10-01, 106 days old: check it is current\)/);
  // The rate is used all the same.
  assert.equal(scanBook([margin], rows, ["Westpac"], { today, references: table("2026-10-01") })[0].revert.low, 7.57);
  // A reference rate written on the row has no date to go stale.
  assert.doesNotMatch(note({ references: table("2026-10-01") }, { ...margin, revert_rate: "8.77 less 1.20" }), /check it is current/);
});

test("a lender moving its variable rates after an entry was made flags the entry", () => {
  const moves = {
    Westpac: [
      { on: "2026-11-10", since: "2026-11-03", OO_PI: 0.25, OO_IO: 0.25, INV_PI: 0.25, INV_IO: 0.25 },
      { on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25, INV_PI: -0.25 },
      { on: "2027-01-05", since: "2026-12-29", INV_PI: -0.1 },
    ],
    Broken: "x",
  };
  // Only moves seen after the entry's day count, and only for that kind of loan.
  assert.deepEqual(movesSince(moves, "Westpac", "OO_PI", "2026-12-15"), { change: -0.25, on: "2026-12-22", count: 1 });
  assert.deepEqual(movesSince(moves, "Westpac", "INV_PI", "2026-12-15"), { change: -0.35, on: "2027-01-05", count: 2 });
  assert.equal(movesSince(moves, "Westpac", "OO_IO", "2026-12-15"), null);
  assert.equal(movesSince(moves, "Westpac", "OO_PI", "2026-12-22"), null); // entered the day the data saw it
  assert.deepEqual(movesSince(moves, "Westpac", "OO_PI", "2026-11-01"), { change: 0, on: "2026-12-22", count: 2 });
  assert.equal(movesSince(moves, "Westpac", "OO_PI", null), null); // no date to compare with
  assert.equal(movesSince(moves, "ANZ", "OO_PI", "2026-01-01"), null);
  assert.equal(movesSince(moves, "Broken", "OO_PI", "2026-01-01"), null);
  assert.equal(movesSince(null, "Westpac", "OO_PI", "2026-01-01"), null);

  assert.equal(movedText({ change: -0.25, on: "2026-12-22" }), "variable rates fell 0.25 by 2026-12-22");
  assert.equal(movedText({ change: 0.1, on: "2026-12-22" }), "variable rates rose 0.10 by 2026-12-22");
  assert.equal(movedText({ change: 0, on: "2026-12-22" }), "variable rates moved, last by 2026-12-22");

  // An entry is flagged for the kinds it holds.
  assert.deepEqual(entryMoves(moves, "Westpac", { OO_PI: 8.77, OO_IO: 9.2, updated: "2026-12-15" }), [
    { kind: "OO_PI", change: -0.25, on: "2026-12-22", count: 1 },
  ]);
  assert.deepEqual(entryMoves(moves, "Westpac", { OO_IO: 9.2, updated: "2026-12-15" }), []);
  assert.deepEqual(entryMoves(moves, "Westpac", { OO_PI: 8.77, updated: null }), []);
  assert.deepEqual(entryMoves(undefined, "Westpac", { OO_PI: 8.77, updated: "2026-12-15" }), []);

  // In a scan the note says so, in place of the entry's age; the rate is used all the same.
  const today = new Date(2027, 0, 15);
  const rows = [row({ brand: "Westpac", productId: "v", rate: 6.5 })];
  const margin = { client: "margin", lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9", revert_rate: "SVR less 1.20%" };
  const scan = (options) => scanBook([margin], rows, ["Westpac"], { today, moves, ...options })[0];
  const table = (updated) => ({ Westpac: { OO_PI: 8.77, updated } });
  const flagged = scan({ references: table("2026-12-15") });
  assert.match(flagged.note, /reference rate listed 2026-12-15, the lender's variable rates fell 0\.25 by 2026-12-22: check it is current\)/);
  assert.equal(flagged.revert.low, 7.57);
  assert.match(scan({ sharedReferences: table("2026-10-01") }).note, /shared reference rate of 2026-10-01, the lender's variable rates moved, last by 2026-12-22: check it is current\)/);
  // Entered after the move: nothing to say. Without the record, age is all there is to go on.
  assert.match(scan({ references: table("2026-12-23") }).note, /reference rate listed 2026-12-23\)/);
  assert.match(scan({ references: table("2026-10-01"), moves: null }).note, /106 days old: check it is current\)/);
  // A reference rate written on the row is the user's own figure: it is not flagged.
  const onRow = scanBook([{ ...margin, revert_rate: "8.77 less 1.20" }], rows, ["Westpac"], { today, moves })[0];
  assert.doesNotMatch(onRow.note, /variable rates/);
});

test("lenders that moved lately are listed, newest first", () => {
  const today = new Date(2027, 0, 15);
  const moves = {
    Westpac: [{ on: "2026-09-01", OO_PI: 0.25 }, { on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25, INV_PI: -0.25 }],
    ANZ: [{ on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25, OO_IO: 0 }],
    "Bank of Tomorrow": [{ on: "2027-02-01", OO_PI: 0.1 }],
    CommBank: [{ on: "2027-01-12", since: "2027-01-05", INV_IO: 0.15 }, { on: "soon", OO_PI: 1 }, null],
  };
  assert.deepEqual(recentMoves(moves, today), [
    { brand: "CommBank", on: "2027-01-12", since: "2027-01-05", kinds: { INV_IO: 0.15 } },
    { brand: "ANZ", on: "2026-12-22", since: "2026-12-15", kinds: { OO_PI: -0.25 } },
    { brand: "Westpac", on: "2026-12-22", since: "2026-12-15", kinds: { OO_PI: -0.25, INV_PI: -0.25 } },
  ]);
  assert.equal(recentMoves(moves, today, 200).length, 4);
  assert.deepEqual(recentMoves(undefined, today), []);
  assert.deepEqual(recentMoves([], today), []);
});

test("the reference rate table can be exported and read back", () => {
  const own = {
    Westpac: { OO_PI: 8.77, INV_IO: 9.6, updated: "2026-12-15", source: "https://example.com/rates?a=1,b=2" },
    ANZ: { OO_IO: 9.3, updated: null },
  };
  const text = referencesToCsv(own);
  assert.equal(
    text,
    'lender,product,OO_PI,OO_IO,INV_PI,INV_IO,updated,source\nANZ,,,9.3,,,,\nWestpac,,8.77,,,9.6,2026-12-15,"https://example.com/rates?a=1,b=2"\n',
  );
  assert.deepEqual(importReferences(text, BRANDS), { table: own, unknown: [], dropped: [] });
  assert.equal(referencesToCsv({}), "lender,product,OO_PI,OO_IO,INV_PI,INV_IO,updated,source\n");

  // As a spreadsheet would write it: its own headers, "%" on the rates, day-first dates.
  const sheet = [
    "Bank,Owner occ. P&I,Investment IO,Entered,Link",
    "NAB,8.50%,9.45%,15/12/2026,https://example.com/nab",
    "Commonwealth Bank,8.8,,1 Dec 2026,",
    "Some Credit Union,8.2,,15/12/2026,",
    "Westpac,n/a,,15/12/2026,",
    "ANZ,8.6,,next week,not a link",
    ",8.1,,15/12/2026,",
  ].join("\r\n");
  assert.deepEqual(importReferences(sheet, BRANDS), {
    table: {
      "NATIONAL AUSTRALIA BANK": { OO_PI: 8.5, INV_IO: 9.45, updated: "2026-12-15", source: "https://example.com/nab" },
      CommBank: { OO_PI: 8.8, updated: "2026-12-01" },
      ANZ: { OO_PI: 8.6, updated: null }, // a date that cannot be read: undated, so flagged
    },
    unknown: ["Some Credit Union"],
    dropped: ["Westpac"],
  });

  // A lender on several lines is put together; a rate column alone is enough.
  const split = "lender,inv_pi,oo_pi\nWestpac,9.1,\nWestpac,,8.77\n";
  assert.deepEqual(importReferences(split, BRANDS).table, { Westpac: { OO_PI: 8.77, INV_PI: 9.1, updated: null } });
  // A fraction is not a percentage, and a file with no rate column is not a reference rates file.
  assert.deepEqual(importReferences("lender,OO_PI\nNAB,0.085", BRANDS), { table: {}, unknown: [], dropped: ["NAB"] });
  assert.throws(() => importReferences("lender,updated\nNAB,2026-12-15", BRANDS), SyntaxError);
  // Nor is a client book, text that is no table, or the JSON file the table used to be kept in.
  assert.throws(() => importReferences("client,lender,balance\nA,NAB,500000", BRANDS), SyntaxError);
  assert.throws(() => importReferences("not a file", BRANDS), SyntaxError);
  assert.throws(() => importReferences("", BRANDS), SyntaxError);
  assert.throws(() => importReferences('{"lenders": {"Westpac": {"OO_PI": 8.77, "updated": "2026-12-15"}}}', BRANDS), SyntaxError);
  assert.throws(() => importReferences(JSON.stringify({ lenders: { Westpac: { OO_PI: 8.77 } } }, null, 2), BRANDS), SyntaxError);

  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell(8.77), "8.77");
  assert.equal(csvCell(null), "");
});

test("site/data/reference-rates.csv is a table the page can read", () => {
  const text = readFileSync(new URL("../site/data/reference-rates.csv", import.meta.url), "utf8");
  assert.deepEqual(referenceCsvProblems(text), []);
  assert.deepEqual(csvHeader(text), ["lender", "product", "oo_pi", "oo_io", "inv_pi", "inv_io", "updated", "source"]);
});

test("a hand-written reference rates CSV has its faults named", () => {
  const head = "lender,OO_PI,OO_IO,INV_PI,INV_IO,updated,source";
  assert.deepEqual(referenceCsvProblems(`${head}\n`), []);
  assert.deepEqual(referenceCsvProblems(`${head}\nWestpac,8.77,,,9.6,2026-12-15,https://example.com/w\nNAB,8.5%,,,,15/12/2026,\n`), []);
  // A spreadsheet's own headers are fine.
  assert.deepEqual(referenceCsvProblems("Bank,Owner occ. P&I,Entered\nNAB,8.5,15 Dec 2026\n"), []);
  assert.deepEqual(
    referenceCsvProblems(
      [
        head,
        "Westpac,0.0877,,,,2026-12-15,",
        "NAB,,,,,2026-12-15,",
        "ANZ,8.6,,,,,",
        "ING,8.5,,,n/a,next week,example.com",
        ",8.1,,,,2026-12-15,",
      ].join("\n"),
    ),
    [
      "Westpac: OO_PI is not a percentage such as 8.77",
      "NAB: no rate",
      'ANZ: no "updated" date',
      "ING: INV_IO is not a percentage such as 8.77",
      "ING: updated is not a date such as 2026-12-15",
      "ING: source is not a web address",
      "line 6: no lender",
    ],
  );
  assert.deepEqual(referenceCsvProblems("lender,OO_PI,notes,\nNAB,8.5,x,\n"), ["unknown column notes", "unknown column (blank)"]);
  assert.deepEqual(referenceCsvProblems("client,balance\nA,500000\n"), [
    'no "lender" column',
    "no rate column (OO_PI, OO_IO, INV_PI, INV_IO)",
    "unknown column client",
    "unknown column balance",
  ]);
  assert.deepEqual(referenceCsvProblems(""), ['no "lender" column', "no rate column (OO_PI, OO_IO, INV_PI, INV_IO)"]);
  assert.deepEqual(csvHeader(""), []);
  assert.deepEqual(csvHeader('"Years Left",LVR %\n1,2'), ["years_left", "lvr"]);
});

test("the shared table is read from the CSV file", () => {
  const head = "lender,OO_PI,OO_IO,INV_PI,INV_IO,updated,source\n";
  // The file as it ships, a missing file, a broken one, and the JSON the table used to be kept in.
  assert.deepEqual(sharedReferences(head, BRANDS), {});
  assert.deepEqual(sharedReferences(null, BRANDS), {});
  assert.deepEqual(sharedReferences(undefined, BRANDS), {});
  assert.deepEqual(sharedReferences("not a table", BRANDS), {});
  assert.deepEqual(sharedReferences('{"lenders": {"Westpac": {"OO_PI": 8.77, "updated": "2026-12-15"}}}', BRANDS), {});
  // A lender may be named as in a client book.
  assert.deepEqual(sharedReferences(`${head}NAB,8.5,,,,15/12/2026,https://example.com/nab\n`, BRANDS), {
    "NATIONAL AUSTRALIA BANK": { OO_PI: 8.5, updated: "2026-12-15", source: "https://example.com/nab" },
  });
  // A name the data does not have is kept as typed, for the page to say so.
  assert.deepEqual(Object.keys(sharedReferences(`${head}Some Credit Union,8.2,,,,2026-12-15,\n`, BRANDS)), ["Some Credit Union"]);

  const shared = sharedReferences(`${head}Westpac,8.52,,,,2026-12-22,\nANZ,8.6,,,,2026-12-01,\nCommBank,8.8,,,,,\nn/a,,,,,2026-12-01,\n`, BRANDS);
  assert.deepEqual(shared, {
    Westpac: { OO_PI: 8.52, updated: "2026-12-22" },
    ANZ: { OO_PI: 8.6, updated: "2026-12-01" },
    CommBank: { OO_PI: 8.8, updated: null },
  });
  // A lender written under two names: the later date wins, the lower line when they are the same.
  const twice = (first, second) => sharedReferences(`${head}NAB,8.5,,,,${first},\nNational Australia Bank,8.4,,,,${second},\n`, BRANDS);
  assert.deepEqual(twice("2026-12-01", "2026-12-15"), { "NATIONAL AUSTRALIA BANK": { OO_PI: 8.4, updated: "2026-12-15" } });
  assert.deepEqual(twice("2026-12-15", "2026-12-01"), { "NATIONAL AUSTRALIA BANK": { OO_PI: 8.5, updated: "2026-12-15" } });
  assert.equal(twice("2026-12-15", "2026-12-15")["NATIONAL AUSTRALIA BANK"].OO_PI, 8.4);
  assert.equal(twice("2026-12-15", "")["NATIONAL AUSTRALIA BANK"].OO_PI, 8.5); // dated beats undated

  const loan = { lender: "Westpac", purpose: "OO", repayment: "PI" };
  assert.deepEqual(referenceFor({}, loan, shared), { rate: 8.52, updated: "2026-12-22", shared: true });
});

test("a lender can have reference rates for particular products", () => {
  const written = {
    Westpac: {
      OO_PI: 9.33,
      updated: "2026-12-15",
      products: {
        " Flexi First ": { OO_PI: 8.68, INV_IO: 9.49, updated: "2026-12-10", source: "https://example.com/ff" },
        Empty: { updated: "2026-12-15" },
        "": { OO_PI: 8.1 },
      },
    },
    "Only products": { products: { Basic: { OO_PI: 8.73 } } },
    Listed: { OO_PI: 9.1, products: ["x"] },
    Nothing: { products: { Basic: { OO_PI: "8.73" } } },
  };
  const table = cleanReferences(written);
  assert.deepEqual(table, {
    Westpac: { OO_PI: 9.33, updated: "2026-12-15", products: { "Flexi First": { OO_PI: 8.68, INV_IO: 9.49, updated: "2026-12-10", source: "https://example.com/ff" } } },
    "Only products": { updated: null, products: { Basic: { OO_PI: 8.73, updated: null } } },
    Listed: { OO_PI: 9.1, updated: null },
  });
  // One line for the standard rates, one for each product; a lender with products alone has no standard line.
  assert.deepEqual(referenceRows(table).map((r) => [r.brand, r.product, r.entry.OO_PI]), [
    ["Listed", null, 9.1],
    ["Only products", "Basic", 8.73],
    ["Westpac", null, 9.33],
    ["Westpac", "Flexi First", 8.68],
  ]);
  assert.deepEqual(referenceRows(table, ["Westpac"]).map((r) => r.product), [null, "Flexi First"]);
  assert.deepEqual(referenceRows(null), []);

  // Out as CSV and back.
  const own = { Westpac: table.Westpac, ANZ: { updated: null, products: { "Simplicity PLUS": { OO_PI: 8.49, updated: "2026-12-15" } } } };
  const text = referencesToCsv(own);
  assert.equal(
    text,
    "lender,product,OO_PI,OO_IO,INV_PI,INV_IO,updated,source\nANZ,Simplicity PLUS,8.49,,,,2026-12-15,\nWestpac,,9.33,,,,2026-12-15,\nWestpac,Flexi First,8.68,,,9.49,2026-12-10,https://example.com/ff\n",
  );
  assert.deepEqual(importReferences(text, BRANDS), { table: own, unknown: [], dropped: [] });
  assert.deepEqual(sharedReferences(text, BRANDS), own);
  assert.deepEqual(referenceCsvProblems(text), []);
  // A file without the column still reads; a product line is held to the same standard.
  assert.deepEqual(importReferences("lender,OO_PI\nWestpac,9.33\n", BRANDS).table, { Westpac: { OO_PI: 9.33, updated: null } });
  assert.deepEqual(referenceCsvProblems("lender,product,OO_PI,updated\nWestpac,Flexi First,0.0868,\n"), [
    "Westpac (Flexi First): OO_PI is not a percentage such as 8.77",
    'Westpac (Flexi First): no "updated" date',
  ]);
  // A lender written under two names: its products are put together, the later line winning for each.
  const head = "lender,product,OO_PI,updated\n";
  assert.deepEqual(sharedReferences(`${head}NAB,,9.27,2026-12-15\nNAB,Base Variable,9.1,2026-12-01\nNational Australia Bank,Base Variable,9.14,2026-12-15\nNational Australia Bank,Other,9.5,2026-12-15\n`, BRANDS), {
    "NATIONAL AUSTRALIA BANK": {
      OO_PI: 9.27,
      updated: "2026-12-15",
      products: { "Base Variable": { OO_PI: 9.14, updated: "2026-12-15" }, Other: { OO_PI: 9.5, updated: "2026-12-15" } },
    },
  });

  assert.equal(namedProduct("Flexi First rate less 0.80%", ["Basic", "Flexi First"]), "Flexi First");
  assert.equal(namedProduct("FLEXI-FIRST less 0.80", ["Flexi First"]), "Flexi First");
  assert.equal(namedProduct("Base Variable less 1", ["Base", "Base Variable"]), "Base Variable"); // the longer name
  assert.equal(namedProduct("basically 7.49", ["Basic"]), null); // whole words only
  assert.equal(namedProduct("SVR less 1.20", ["Basic", "Flexi First"]), null);
  assert.equal(namedProduct("", []), null);
});

test("a product named in the contract takes that product's reference rate", () => {
  const shared = {
    Westpac: { OO_PI: 9.33, OO_IO: 9.92, updated: "2026-12-15", products: { "Flexi First": { OO_PI: 8.68, updated: "2026-12-10" } } },
    ANZ: { OO_PI: 9.14, updated: "2026-12-15", products: { "Simplicity PLUS": { OO_PI: 8.49, updated: "2026-12-15" } } },
  };
  const loan = { lender: "Westpac", purpose: "OO", repayment: "PI" };
  assert.deepEqual(referenceFor(null, loan, shared), { rate: 9.33, updated: "2026-12-15", shared: true });
  assert.deepEqual(referenceFor(null, loan, shared, "flexi first"), { rate: 8.68, updated: "2026-12-10", shared: true, product: "Flexi First" });
  // The standard rate does not stand in for a product's: Flexi First has no interest-only rate here.
  assert.equal(referenceFor(null, { ...loan, repayment: "IO" }, shared, "Flexi First"), null);
  // A name no table has is ignored, and the user's own line for the product wins.
  assert.deepEqual(referenceFor(null, loan, shared, "Rocket"), { rate: 9.33, updated: "2026-12-15", shared: true });
  const own = { Westpac: { updated: null, products: { "flexi first": { OO_PI: 8.7, updated: "2026-12-20" } } } };
  assert.deepEqual(referenceFor(own, loan, shared, "Flexi First"), { rate: 8.7, updated: "2026-12-20", product: "flexi first" });
  assert.deepEqual(referenceFor(own, loan, shared), { rate: 9.33, updated: "2026-12-15", shared: true }); // own has no standard line

  assert.deepEqual(contractRevert("Flexi First rate less 0.80%", { loan, shared }), {
    rate: 7.88, reference: 8.68, margin: 0.8, listed: "2026-12-10", shared: true, product: "Flexi First",
  });
  assert.deepEqual(contractRevert("SVR less 1.20%", { loan, shared }), { rate: 8.13, reference: 9.33, margin: 1.2, listed: "2026-12-15", shared: true });
  // The book's product column names it when the revert rate does not.
  assert.deepEqual(contractRevert("less 0.80", { loan, shared, product: "Flexi First Option Home Loan" }).rate, 7.88);
  assert.equal(contractRevert("SVR less 1.20%", { loan, shared, product: "Rocket Repay" }).rate, 8.13);
  // "PLUS" in a product's name is not a loading.
  assert.deepEqual(contractRevert("Simplicity PLUS less 0.50", { loan: { ...loan, lender: "ANZ" }, shared }), {
    rate: 7.99, reference: 8.49, margin: 0.5, listed: "2026-12-15", shared: true, product: "Simplicity PLUS",
  });
  // A figure in the contract, or a reference rate on the row, is used as before.
  assert.deepEqual(contractRevert("7.57 (Flexi First less 1.20)", { loan, shared }), { rate: 7.57, margin: 1.2 });
  assert.deepEqual(contractRevert("Flexi First less 0.80", { loan, shared, reference: 8.6 }), { rate: 7.8, reference: 8.6, margin: 0.8 });
  // The product is named but has no rate for this kind of loan: the margin stands alone.
  assert.deepEqual(contractRevert("Flexi First less 0.80", { loan: { ...loan, repayment: "IO" }, shared }), { margin: 0.8 });

  const today = new Date(2026, 11, 20);
  const rows = [row({ brand: "Westpac", productId: "v", rate: 6.5 })];
  const base = { lender: "Westpac", balance: "500000", years_left: "25", lvr: "70", purpose: "OO", repayment: "PI", fixed_until: "2027-03-01", rate: "5.9" };
  const records = [
    { ...base, client: "named", revert_rate: "Flexi First less 0.80%" },
    { ...base, client: "column", revert_rate: "less 0.80%", product: "Flexi First" },
    { ...base, client: "standard", revert_rate: "SVR less 0.80%" },
  ];
  const by = Object.fromEntries(scanBook(records, rows, ["Westpac"], { today, sharedReferences: shared }).map((r) => [r.loan.client, r]));
  assert.match(by.named.note, /rolls to 7\.88% \(contract: 8\.68% less 0\.80, shared Flexi First reference rate of 2026-12-10\)/);
  assert.match(by.column.note, /rolls to 7\.88% \(contract: 8\.68% less 0\.80, shared Flexi First reference rate of 2026-12-10\)/);
  assert.match(by.standard.note, /rolls to 8\.53% \(contract: 9\.33% less 0\.80, shared reference rate of 2026-12-15\)/);
  assert.equal(by.named.loan.revertProduct, "Flexi First");
  assert.equal(by.standard.loan.revertProduct, null);
  const mine = scanBook([records[0]], rows, ["Westpac"], { today, references: own, sharedReferences: shared })[0];
  assert.match(mine.note, /rolls to 7\.90% \(contract: 8\.70% less 0\.80, flexi first reference rate listed 2026-12-20\)/);

  // A product's line is listed for the notification under its own name.
  const moves = { Westpac: [{ on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25 }] };
  assert.deepEqual(sharedToCheck(moves, shared).map((e) => [e.brand, e.product, e.updated, e.kinds[0].rate]), [
    ["Westpac", undefined, "2026-12-15", 9.33],
    ["Westpac", "Flexi First", "2026-12-10", 8.68],
  ]);
});

test("shared entries made before a move are listed for the notification", () => {
  const moves = {
    Westpac: [{ on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25, INV_PI: -0.25 }],
    ANZ: [{ on: "2026-12-22", since: "2026-12-15", OO_PI: -0.25 }],
  };
  const shared = {
    Westpac: { OO_PI: 8.77, INV_IO: 9.6, updated: "2026-12-01", source: "https://example.com/w" },
    ANZ: { OO_PI: 8.6, updated: "2026-12-22" }, // entered the day the data saw the move
    CommBank: { OO_PI: 8.8, updated: "2026-12-01" }, // did not move
    "ING BANK (Australia) Ltd": { OO_PI: 8.54, updated: null }, // no date to compare with
  };
  assert.deepEqual(sharedToCheck(moves, shared), [
    {
      brand: "Westpac",
      updated: "2026-12-01",
      source: "https://example.com/w",
      kinds: [{ kind: "OO_PI", change: -0.25, on: "2026-12-22", count: 1, rate: 8.77 }],
    },
  ]);
  assert.deepEqual(sharedToCheck(undefined, shared), []);
  assert.deepEqual(sharedToCheck(moves, null), []);

  // The script reads a folder like site/data, with the shared file or without it.
  const script = fileURLToPath(new URL("../tools/shared-to-check.mjs", import.meta.url));
  const run = (folder) => JSON.parse(execFileSync(process.execPath, [script, folder], { encoding: "utf8" }));
  const folder = mkdtempSync(join(tmpdir(), "rate-review-"));
  try {
    const rows = ["Westpac", "ANZ", "NATIONAL AUSTRALIA BANK"].map((brand) => ({ brand }));
    const nab = { on: "2026-12-22", since: "2026-12-15", INV_IO: 0.1 };
    writeFileSync(join(folder, "rates.json"), JSON.stringify({ rows, moves: { ...moves, "NATIONAL AUSTRALIA BANK": [nab] } }));
    assert.deepEqual(run(folder), []);
    // In the file a lender may be named as in a client book.
    const csv = "lender,OO_PI,INV_IO,updated,source\nNAB,8.5,9.45,1/12/2026,\nANZ,8.6,,22/12/2026,\nWestpac,8.77,9.6,2026-12-01,https://example.com/w\n";
    writeFileSync(join(folder, "reference-rates.csv"), csv);
    assert.deepEqual(run(folder), [
      { brand: "NATIONAL AUSTRALIA BANK", updated: "2026-12-01", kinds: [{ kind: "INV_IO", change: 0.1, on: "2026-12-22", count: 1, rate: 9.45 }] },
      { brand: "Westpac", updated: "2026-12-01", source: "https://example.com/w", kinds: [{ kind: "OO_PI", change: -0.25, on: "2026-12-22", count: 1, rate: 8.77 }] },
    ]);
    // A JSON file left behind from before is not read: its ANZ entry would be listed if it were.
    writeFileSync(join(folder, "reference-rates.json"), JSON.stringify({ lenders: { ANZ: { OO_PI: 8.6, updated: "2026-12-01" } } }));
    assert.deepEqual(run(folder).map((entry) => entry.brand), ["NATIONAL AUSTRALIA BANK", "Westpac"]);
    writeFileSync(join(folder, "reference-rates.csv"), "not a table");
    assert.deepEqual(run(folder), []);
  } finally {
    rmSync(folder, { recursive: true });
  }
  // With no folder named it reads the repository's own site/data.
  assert.ok(Array.isArray(JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8" }))));
});

test("only safe sign-up links are shown", () => {
  const value = {
    about: "x",
    subscribe: "https://groups.example.com/g/rate-review",
    unsubscribe: "mailto:leave@example.com?subject=unsubscribe",
    chat: "http://chat.example.com/invite",
    issues: "javascript:alert(1)",
  };
  assert.deepEqual(notifyLinks(value), { subscribe: value.subscribe, unsubscribe: value.unsubscribe });
  assert.deepEqual(notifyLinks({ subscribe: "mailto:join@example.com", unsubscribe: "https://x.example.com/a b", chat: 5 }), {});
  assert.deepEqual(notifyLinks({ chat: "https://chat.example.com/invite", issues: "https://github.com/example/repo/issues" }), {
    chat: "https://chat.example.com/invite",
    issues: "https://github.com/example/repo/issues",
  });
  assert.deepEqual(notifyLinks({ subscribe: "", unsubscribe: "" }), {});
  assert.deepEqual(notifyLinks(null), {});
  assert.deepEqual(NOTIFY_LINKS.map(([name]) => name), ["subscribe", "chat", "issues", "unsubscribe"]);
});

test("site/data/notify.json holds only links the page can use", () => {
  const file = JSON.parse(readFileSync(new URL("../site/data/notify.json", import.meta.url), "utf8"));
  const names = NOTIFY_LINKS.map(([name]) => name);
  assert.deepEqual(Object.keys(file).filter((key) => key !== "about" && !names.includes(key)), []);
  // A link that is filled in must be one the page and the email will use.
  const filled = Object.fromEntries(names.filter((name) => file[name] !== "" && file[name] != null).map((name) => [name, file[name]]));
  assert.deepEqual(notifyLinks(file), filled);
});

test("csvCell leaves negative numbers as numbers and still guards text", () => {
  assert.equal(csvCell(-350), "-350");
  assert.equal(csvCell("-350"), "'-350");
  assert.equal(csvCell("=1+1"), "'=1+1");
});

test("a revert rate with a hyphen in its wording is a rate, not a margin", () => {
  for (const text of ["7.49% p.a. - variable", "7.49 - P&I"]) assert.deepEqual(readRevert(text, 9.33), { rate: 7.49 }, text);
  assert.equal(readRevert("SVR less 1.20", 9.33).rate, 8.13);
});

test("tierEnds gives the day that closes a tier, also when only a settle-by date does", () => {
  const today = new Date(2026, 11, 16);
  assert.equal(tierEnds({ settle: { by: "2026-12-10" } }), "2026-12-10");
  assert.equal(tierEnds({ until: "2027-02-28", settle: { by: "2026-12-10", days: 120 } }), "2026-12-10");
  assert.equal(tierEnds({ settle: { days: 120 } }), null);
  assert.equal(tierClosed({ settle: { by: "2026-12-10" } }, today), true);
  assert.equal(tierClosed({ until: "2026-12-16" }, today), false);
});

test("the time left wins over the original term, and a term in months is not read as years", () => {
  const read = (header, row) => {
    const records = parseCsv(`Client,Balance,Rate,Purpose,Repayment,${header}\nA,500000,7,OO,PI,${row}\n`);
    return toLoan(applyColumns(records, mapColumns(Object.keys(records[0]), {}, records))[0], ["ANZ"]);
  };
  assert.equal(read("Loan Term,Months Remaining", "360,240").years, 20);
  assert.equal(read("Loan Term", "25").years, 25);
  assert.match(read("Loan Term", "360").error, /years_left/);
});

test("importReferences puts a lender written under two names together", () => {
  const text = "lender,product,OO_PI,updated\nNAB,,9.27,2026-12-15\nNational Australia Bank,Base Variable,9.14,2026-12-15\n";
  const { table } = importReferences(text, ["NATIONAL AUSTRALIA BANK"]);
  assert.equal(table["NATIONAL AUSTRALIA BANK"].OO_PI, 9.27);
  assert.equal(table["NATIONAL AUSTRALIA BANK"].products["Base Variable"].OO_PI, 9.14);
});
