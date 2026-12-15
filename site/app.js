import { checkLoan, displayName, monthlyRepayment, parseCsv, scanBook } from "./compare.mjs";

const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const pct = (n) => (n == null ? "—" : `${n.toFixed(2)}%`);
const $ = (sel) => document.querySelector(sel);

let DATA = null;
let BRANDS = [];
let lastScan = [];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (v != null) node.setAttribute(k, v);
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(String(c ?? "")));
  return node;
}

function productCell(row) {
  // Only link to the lender's own https page.
  return row.url && /^https:\/\//.test(row.url)
    ? el("a", { href: row.url, target: "_blank", rel: "noopener noreferrer" }, row.product)
    : row.product;
}

// ---------- one loan ----------

function readLoan() {
  const f = new FormData($("#loan-form"));
  return {
    rate: parseFloat(f.get("rate")),
    balance: parseFloat(f.get("balance")),
    years: parseFloat(f.get("years")),
    lvr: parseFloat(f.get("lvr")),
    purpose: f.get("purpose"),
    repayment: f.get("repayment"),
    lender: f.get("lender") || null,
    type: "VARIABLE",
  };
}

function renderCheck() {
  const loan = readLoan();
  const summary = $("#check-summary");
  const body = $("#offers tbody");
  body.replaceChildren();
  if (![loan.rate, loan.balance, loan.years, loan.lvr].every((n) => n > 0)) {
    summary.replaceChildren(el("p", {}, "Fill in rate, balance, years and LVR."));
    return;
  }
  const { offers, best, atLender } = checkLoan(DATA.rows, loan, { limit: 12 });
  const now = monthlyRepayment(loan.balance, loan.rate, loan.years, loan.repayment);
  const parts = [];
  if (!best) {
    parts.push(el("p", {}, "No published variable rate matches this loan."));
  } else if (best.gap <= 0) {
    parts.push(el("p", { class: "good" }, `${pct(loan.rate)} is at or below the lowest matching published rate (${pct(best.row.rate)}).`));
  } else {
    parts.push(
      el(
        "p",
        { class: "headline" },
        `Lowest matching rate: ${pct(best.row.rate)} at ${displayName(best.row.brand)} — `,
        el("strong", {}, `${pct(best.gap)} lower`),
        `, about ${money.format(best.monthly)}/month or ${money.format(best.annual)}/year.`,
      ),
    );
  }
  if (loan.lender) {
    parts.push(
      atLender
        ? el(
            "p",
            {},
            `Best published rate at ${displayName(loan.lender)} for this loan: ${pct(atLender.row.rate)} (${atLender.row.product})`,
            atLender.gap > 0 ? ` — worth asking them to reprice (${money.format(atLender.annual)}/year).` : ".",
          )
        : el("p", {}, `${displayName(loan.lender)} publishes no matching variable rate.`),
    );
  }
  parts.push(el("p", { class: "muted" }, `Current repayment ≈ ${money.format(now)}/month.`));
  summary.replaceChildren(...parts);

  for (const o of offers) {
    const tr = el(
      "tr",
      { class: o.row.brand === loan.lender ? "own" : null },
      el("td", {}, displayName(o.row.brand)),
      el("td", {}, productCell(o.row)),
      el("td", { class: "num" }, pct(o.row.rate)),
      el("td", { class: "num" }, pct(o.row.comparisonRate)),
      el("td", { class: "num" }, money.format(now - o.monthly)),
      el("td", { class: `num ${o.monthly > 0 ? "save" : ""}` }, o.monthly > 0 ? money.format(o.monthly) : "—"),
    );
    body.append(tr);
  }
}

// ---------- client book ----------

const STATUS = {
  reprice: ["Ask lender to reprice", "tag reprice"],
  refinance: ["Refinance candidate", "tag refi"],
  ok: ["OK", "tag ok"],
  none: ["No match", "tag none"],
  error: ["Fix row", "tag err"],
};

function renderBook(records) {
  const threshold = parseFloat($("#threshold").value) || 0;
  lastScan = scanBook(records, DATA.rows, BRANDS, { threshold });
  const body = $("#book tbody");
  body.replaceChildren();
  for (const r of lastScan) {
    const [label, cls] = STATUS[r.status];
    const target = r.status === "reprice" || r.status === "refinance" ? r.target : null;
    body.append(
      el(
        "tr",
        {},
        el("td", {}, r.loan.client),
        el("td", {}, r.loan.lender ? displayName(r.loan.lender) : r.loan.lenderInput),
        el("td", { class: "num" }, Number.isFinite(r.loan.balance) ? money.format(r.loan.balance) : "—"),
        el("td", { class: "num" }, Number.isFinite(r.loan.rate) ? pct(r.loan.rate) : "—"),
        el("td", {}, el("span", { class: cls }, label), r.note ? el("div", { class: "note" }, r.note) : ""),
        el("td", {}, target ? `${displayName(target.row.brand)} · ${target.row.product}` : ""),
        el("td", { class: "num" }, target ? pct(target.row.rate) : ""),
        el("td", { class: "num save" }, r.annual > 0 ? money.format(r.annual) : ""),
      ),
    );
  }
  const flagged = lastScan.filter((r) => r.status === "reprice" || r.status === "refinance");
  const reprice = flagged.filter((r) => r.status === "reprice").length;
  const total = flagged.reduce((s, r) => s + r.annual, 0);
  const errors = lastScan.filter((r) => r.status === "error").length;
  $("#book-summary").replaceChildren(
    el(
      "p",
      { class: "headline" },
      `${flagged.length} of ${lastScan.length} clients pay at least ${threshold.toFixed(2)}% more than a published rate`,
      flagged.length ? ` — ${money.format(total)}/year in total. ${reprice} can start with a repricing request to their current lender.` : ".",
    ),
    errors ? el("p", { class: "muted" }, `${errors} row(s) need fixing; see "Fix row".`) : "",
  );
  $("#download").disabled = !lastScan.length;
}

function csvCell(v) {
  const s = String(v ?? "");
  // Leading = + - @ would run as a formula when the CSV is opened in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function downloadResults() {
  const head = ["client", "lender", "balance", "rate", "action", "target_lender", "target_product", "target_rate", "saving_per_year", "note"];
  const lines = [head.join(",")];
  for (const r of lastScan) {
    const t = r.status === "reprice" || r.status === "refinance" ? r.target : null;
    lines.push(
      [
        r.loan.client,
        r.loan.lender ? displayName(r.loan.lender) : r.loan.lenderInput,
        r.loan.balance,
        r.loan.rate,
        STATUS[r.status][0],
        t ? displayName(t.row.brand) : "",
        t ? t.row.product : "",
        t ? t.row.rate : "",
        r.annual ? Math.round(r.annual) : "",
        r.note ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = el("a", { href: url, download: "rate-review-results.csv" });
  document.body.append(a);
  a.click();
  a.remove();
  // Some browsers start the download asynchronously; revoking at once can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let lastRecords = null;
async function loadBook(text) {
  lastRecords = parseCsv(text);
  renderBook(lastRecords);
}

// ---------- wiring ----------

function selectTab(name) {
  for (const t of ["check", "book"]) {
    $(`#tab-${t}`).setAttribute("aria-selected", String(t === name));
    $(`#panel-${t}`).hidden = t !== name;
  }
}

async function init() {
  const res = await fetch("data/rates.json", { cache: "no-cache" });
  DATA = await res.json();
  BRANDS = [...new Set(DATA.rows.map((r) => r.brand))].sort((a, b) => displayName(a).localeCompare(displayName(b)));

  const fetched = new Date(DATA.fetchedAt);
  $("#data-meta").textContent =
    `${DATA.rows.length.toLocaleString()} published rates from ${BRANDS.length} lenders · ` +
    `fetched ${fetched.toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}`;
  const missing = DATA.brands.filter((b) => b.error && !b.products).map((b) => displayName(b.name));
  if (missing.length) $("#coverage").textContent = `Not reachable at fetch time: ${missing.join(", ")}.`;

  const select = $("#lender-select");
  for (const b of BRANDS) select.append(el("option", { value: b }, displayName(b)));

  $("#loan-form").addEventListener("input", renderCheck);
  $("#tab-check").addEventListener("click", () => selectTab("check"));
  $("#tab-book").addEventListener("click", () => selectTab("book"));
  $("#book-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (file) await loadBook(await file.text());
  });
  $("#load-sample").addEventListener("click", async () => {
    await loadBook(await (await fetch("sample-book.csv")).text());
  });
  $("#threshold").addEventListener("input", () => lastRecords && renderBook(lastRecords));
  $("#download").addEventListener("click", downloadResults);
  renderCheck();
}

init().catch((err) => {
  $("#data-meta").textContent = `Could not load rate data: ${err.message}`;
});
