import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bestOffers,
  checkLoan,
  lenderDeals,
  matches,
  monthlyRepayment,
  parseCsv,
  resolveLender,
  scanBook,
  suggestLenders,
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
