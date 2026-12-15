import {
  BOOK_FIELDS,
  applyColumns,
  cashbackAmount,
  cashbackTier,
  checkFixedLoan,
  checkLoan,
  cleanReferences,
  sharedReferences,
  NOTIFY_LINKS,
  notifyLinks,
  contractRevert,
  dayOf,
  displayName,
  referencesToCsv,
  referenceRows,
  csvCell,
  feeKey,
  importReferences,
  isoDay,
  lenderDeals,
  mapColumns,
  missingColumns,
  monthlyRepayment,
  parseCsv,
  marginText,
  parseDate,
  REFERENCE_KINDS,
  repayText,
  resolveLender,
  sameGroup,
  savings,
  scanBook,
  settleText,
  staleText,
  movesSince,
  movedText,
  entryMoves,
  recentMoves,
  suggestLenders,
  termLabel as termName,
  tierClosed,
} from "./compare.mjs";

const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const pct = (n) => (n == null ? "—" : `${n.toFixed(2)}%`);
const $ = (sel) => document.querySelector(sel);

let DATA = null;
let BRANDS = [];
let lastScan = [];
// Lenders the broker can write loans with: a Set of brand names, or null for every lender.
let PANEL = null;
const PANEL_KEY = "rate-review.panel";
// Lenders' reference rates as the user entered them: {brand: {OO_PI?, OO_IO?, INV_PI?, INV_IO?, updated}}.
let REFERENCES = {};
const REFERENCES_KEY = "rate-review.references";
// The same table as kept in the repository (data/reference-rates.csv), for everyone who opens the site.
let SHARED_REFERENCES = {};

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
  const name =
    row.url && /^https:\/\//.test(row.url)
      ? el("a", { href: row.url, target: "_blank", rel: "noopener noreferrer" }, row.product)
      : row.product;
  return row.offset ? el("span", {}, name, el("span", { class: "chip" }, "offset")) : name;
}

// ---------- fees ----------

const switchCost = () => Math.max(0, parseFloat($("#switch-cost").value) || 0);
// How cashback offers are counted: "" (not at all), "broker" or "direct" (see cashbackAmount).
const cashbackMode = () => $("#cashback-mode").value;
// The data's cashback map when offers are to be counted in net figures, else null.
const countedCashback = () => (cashbackMode() ? (DATA.cashback ?? null) : null);
/** How long the loan is expected to stay with a new lender, in months; null when the box is blank. */
const stayMonths = () => {
  const months = parseFloat($("#stay-months").value);
  return months >= 0 ? months : null;
};
const cashbackOptions = () => ({ cashback: countedCashback(), cashbackChannel: cashbackMode() || "direct", stayMonths: stayMonths() });
// An offer that says it is for direct or online applications only.
const directOnly = (offer) => "open" in offer && !offer.open;

/** "$2,000" or "$2,000–$4,000". */
const cashbackRange = (offer) =>
  offer.min === offer.max ? money.format(offer.min) : `${money.format(offer.min)}–${money.format(offer.max)}`;

/** A product's published set-up and yearly fees; the tooltip names the fees that were counted. */
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-02-28" -> "28 Feb 2027". */
function shortDate(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

/** What a product's cashback offer means for this loan, in a few words. */
function cashbackText(offer, loan, brand) {
  // Paid for a loan that comes in from outside: not from the lender itself or a sister brand.
  if (sameGroup(brand, loan.lender)) {
    return `cashback ${cashbackRange(offer)}: not for a loan already with ${brand === loan.lender ? "this lender" : "this banking group"}`;
  }
  if (!offer.tiers) {
    // Data from before tiers were read: the range, and who can have it.
    const upTo = offer.open && offer.open.max < offer.max ? ` (${money.format(offer.max)} direct)` : "";
    return directOnly(offer) ? `cashback ${cashbackRange(offer)}, direct only` : `cashback ${cashbackRange(offer.open ?? offer)}${upTo}`;
  }
  // The data can be a week old: an offer that has closed since is not on offer any more.
  const today = new Date();
  if (offer.tiers.every((t) => tierClosed(t, today))) {
    return `cashback offer closed ${shortDate(offer.tiers.map((t) => t.until).sort().at(-1))}`;
  }
  const direct = cashbackAmount(offer, "direct", loan, today);
  const broker = cashbackAmount(offer, "broker", loan, today);
  const until = cashbackTier(offer, broker ? "broker" : "direct", loan, today)?.until;
  const closes = until ? `, closes ${shortDate(until)}` : "";
  if (!direct) {
    // Between two published tiers (seen: tiers to $499,999 and from $750,000) is not a refusal.
    const floors = offer.tiers.filter((t) => t.minLoan != null).map((t) => t.minLoan);
    const lvrFits = offer.tiers.some((t) => t.maxLvr == null || !(loan.lvr > t.maxLvr));
    const between = lvrFits && floors.length > 1 && loan.balance >= Math.min(...floors) && loan.balance < Math.max(...floors);
    return `cashback ${cashbackRange(offer)}: ${between ? "no tier published for this loan size" : "this loan does not qualify"}`;
  }
  if (!broker) return `cashback ${money.format(direct)}, direct only${closes}`;
  return (broker === direct ? `cashback ${money.format(direct)}` : `cashback ${money.format(broker)} (${money.format(direct)} direct)`) + closes;
}

function feesCell(row, loan) {
  // A data file from before fees were collected has no fee map at all; the footer says so.
  if (!DATA.fees) return el("td", { class: "num" }, "—");
  const fees = DATA.fees[feeKey(row)];
  if (!fees) return el("td", { class: "num", title: "No fee list is published for this product." }, "not published");
  const text = `${money.format(fees.upfront)}${fees.more ? "+" : ""}${fees.annual ? ` + ${money.format(fees.annual)}/yr` : ""}`;
  const lines = fees.items.map(([name, amount, kind]) => `${name}: ${money.format(amount)}${kind === "yearly" ? " a year" : ""}`);
  if (fees.more) lines.push("Plus a fee with no fixed amount published.");
  const cell = el("td", { class: "num", title: lines.join("\n") || "No set-up or yearly fee listed." }, text);
  const offer = DATA.cashback?.[feeKey(row)];
  if (offer) {
    // The bank's own conditions: loan size, refinance only, direct applications only.
    cell.append(el("div", { class: "note", title: offer.info.join("\n\n") || "See the lender's terms." }, cashbackText(offer, loan, row.brand)));
    // What this loan's tier asks for: how soon to settle, and what goes back if the loan leaves early.
    const today = new Date();
    const tier = sameGroup(row.brand, loan.lender)
      ? null
      : (cashbackTier(offer, "broker", loan, today) ?? cashbackTier(offer, "direct", loan, today));
    if (tier?.settle) cell.append(el("div", { class: "note" }, settleText(tier.settle)));
    if (tier?.repay) cell.append(el("div", { class: "note" }, repayText(tier.repay)));
  }
  return cell;
}

function breakEven(net, sameLender) {
  if (sameLender && net.upfront === 0) return "—"; // a reprice has nothing to recover
  if (net.breakEvenMonths === Infinity) return "never";
  return net.breakEvenMonths > 0 ? `${Math.ceil(net.breakEvenMonths)} mths` : "at once";
}

// ---------- one loan ----------

function readLoan() {
  const f = new FormData($("#loan-form"));
  const loan = {
    rate: parseFloat(f.get("rate")),
    balance: parseFloat(f.get("balance")),
    years: parseFloat(f.get("years")),
    lvr: parseFloat(f.get("lvr")),
    purpose: f.get("purpose"),
    repayment: f.get("repayment"),
    lender: f.get("lender") || null,
    annualFee: Math.max(0, parseFloat(f.get("annualFee")) || 0),
    offset: f.get("offset") === "on",
    fixedUntil: parseDate(f.get("fixedUntil")), // a day number, or null for a variable loan
    type: "VARIABLE",
  };
  // From the client's contract, as a figure, as "8.77 less 1.20", or as a margin alone when
  // the lender is in the reference rates table; blank to estimate it.
  const revert = contractRevert(f.get("revertRate"), { loan, references: REFERENCES, shared: SHARED_REFERENCES });
  const rolls = revert?.rate >= 1 && revert.rate < 20;
  return {
    ...loan,
    revertRate: rolls ? revert.rate : null,
    revertReference: rolls ? (revert.reference ?? null) : null,
    revertListed: rolls ? (revert.listed ?? null) : null,
    revertShared: rolls && Boolean(revert.shared),
    revertProduct: rolls ? (revert.product ?? null) : null,
    revertMargin: revert?.margin ?? null,
    revertUnread: String(f.get("revertRate") ?? "").trim() !== "" && !rolls, // typed, but not a rate
  };
}

/** The paragraphs about a loan still on a fixed rate: the break cost, the rate it rolls to, and whether leaving pays. */
/**
 * What to say about a reference rate taken from a table: the lender's variable rates moved
 * after it was entered, or the entry is old. "" when it came from the row or is fresh.
 */
function referenceWarning(loan, revert) {
  if (!revert.listed) return "";
  const day = typeof revert.listed === "string" ? revert.listed : null;
  const moved = day ? movesSince(DATA.moves, loan.lender, `${loan.purpose}_${loan.repayment}`, day) : null;
  if (moved) {
    const after = moved.change ? ` If the reference rate moved with them, the loan rolls to ${pct(revert.low + moved.change)}.` : "";
    return ` ${displayName(loan.lender)}'s ${movedText({ ...moved, on: shortDate(moved.on) })}, after that reference rate was entered.${after} Check it and enter it again.`;
  }
  // A reference rate moves with every rate change: an old entry is used, and flagged.
  const stale = staleText(day);
  return stale ? ` That reference rate is ${stale.replace(/^no date/, "undated")}.` : "";
}

function fixedParts(loan, fixed) {
  const { breaking, revert, best, atLender } = fixed;
  const months = Math.round(fixed.monthsLeft);
  const left = months < 1 ? "less than a month" : months === 1 ? "1 month" : `${months} months`;
  const lender = loan.lender ? displayName(loan.lender) : null;
  const basis = breaking ? `${lender}'s ${termName(breaking.fixedMonths)} fixed rate is now ${pct(breaking.rate)}` : "";
  const cost = !lender
    ? "Choose the current lender to estimate the break cost and the rate the loan would roll to."
    : !breaking
      ? `${lender} publishes no matching fixed rate, so the break cost cannot be estimated.`
      : breaking.cost > 0
        ? `Leaving now would cost about ${money.format(breaking.cost)} in break costs (estimate: ${basis}).`
        : `No break cost is expected (${basis}).`;
  const parts = [el("p", {}, `Fixed until ${isoDay(loan.fixedUntil)}, ${left} away. ${cost}`)];
  if (best && best.gap > 0) {
    const counted = `after ${breaking ? "the break cost, " : ""}fees and switching costs`;
    parts.push(
      el(
        "p",
        { class: best.termNet > 0 ? "good" : null },
        best.termNet > 0
          ? `Moving to ${displayName(best.row.brand)} now leaves about ${money.format(best.termNet)} by the end of the fixed term, ${counted}.`
          : `Moving to ${displayName(best.row.brand)} now does not pay: about ${money.format(-best.termNet)} behind by the end of the fixed term, ${counted}.`,
        breaking ? "" : " The break cost is not counted.",
      ),
    );
  }
  if (loan.revertUnread) {
    parts.push(
      el(
        "p",
        {},
        loan.revertMargin != null
          ? "The revert rate entered gives a margin but no reference rate. "
          : "The revert rate entered could not be read. ",
        'Write the figure ("7.49") or the reference rate and the margin ("8.77 less 1.20"), or enter the lender under "Reference rates" above.',
        revert ? " The estimate is used instead." : "",
      ),
    );
  }
  if (revert) {
    const range = revert.low === revert.high ? pct(revert.low) : `${revert.low.toFixed(2)}–${pct(revert.high)}`;
    // What the lender's own best variable rate is worth against the rate the loan would land on.
    const ask = atLender && atLender.row.rate < revert.low ? savings({ ...loan, rate: revert.low }, atLender.row.rate) : null;
    parts.push(
      el(
        "p",
        {},
        revert.contract
          ? `If nothing is done at the end of the term, the loan rolls to ${range} (the rate entered from the contract${
              revert.reference != null ? `: ${marginText(revert.reference, revert.margin)}` : ""
            }${
              !revert.listed
                ? ""
                : `, with the ${revert.product ? `${revert.product} ` : ""}reference rate ${revert.shared ? "from the shared file" : "you entered"}${
                    typeof revert.listed === "string" ? `${revert.shared ? ", checked" : ""} on ${shortDate(revert.listed)}` : ""
                  }`
            }).${referenceWarning(loan, revert)}`
          : `If nothing is done at the end of the term, the loan is estimated to roll to ${range} (read from ${lender}'s comparison rates).`,
        ask ? ` Asking for ${pct(atLender.row.rate)} at rollover instead is worth about ${money.format(ask.annual)}/year.` : "",
      ),
    );
  }
  parts.push(
    el(
      "p",
      { class: "muted" },
      breaking
        ? "The break cost is a rule of thumb, not the lender's quote. Net first year and break-even below include it and count only the months left on the fixed term."
        : "Net first year and break-even below leave out the break cost and count only the months left on the fixed term.",
    ),
  );
  return parts;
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
  const costs = { fees: DATA.fees, switchCost: switchCost(), ...cashbackOptions() };
  // A fixed term still running: leaving has a break cost, and only the months left count.
  const fixedDays = loan.fixedUntil == null ? 0 : loan.fixedUntil - dayOf(new Date());
  const options = { limit: 12, panel: PANEL, ...costs };
  const fixed = fixedDays > 0 ? checkFixedLoan(DATA.rows, loan, fixedDays, options) : null;
  const { offers, best, atLender } = fixed ?? checkLoan(DATA.rows, loan, options);
  const now = monthlyRepayment(loan.balance, loan.rate, loan.years, loan.repayment);
  const onPanel = PANEL ? " on your panel" : "";
  const withOffset = loan.offset ? " with an offset account" : "";
  const parts = [];
  if (!best) {
    parts.push(el("p", {}, `No published variable rate${withOffset}${onPanel} matches this loan.`));
  } else if (best.gap <= 0) {
    parts.push(
      el("p", { class: "good" }, `${pct(loan.rate)} is at or below the lowest matching published rate${onPanel} (${pct(best.row.rate)}).`),
    );
  } else {
    parts.push(
      el(
        "p",
        { class: "headline" },
        `Lowest matching rate${withOffset}${onPanel}: ${pct(best.row.rate)} at ${displayName(best.row.brand)} — `,
        el("strong", {}, `${pct(best.gap)} lower`),
        `, about ${money.format(best.monthly)}/month or ${money.format(best.annual)}/year.`,
      ),
    );
    const net = best.net;
    const unknown = net.feesKnown || !DATA.fees ? "" : " The lender publishes no fee list for this product.";
    if (!fixed) parts.push(
      el(
        "p",
        {},
        net.breakEvenMonths === Infinity
          ? `After fees there is no saving: that product's ${money.format(net.annualFee)}/year in fees outweighs the lower rate.`
          : `After fees${net.cashback ? ` and a ${money.format(net.cashback)} cashback` : ""}: ` +
              `${money.format(net.firstYear)} in the first year` +
              (net.breakEvenMonths > 0
                ? `; the ${money.format(net.upfront - net.cashback)} it costs to switch` +
                  `${net.cashback ? " after the cashback" : ""} is recovered in ${Math.ceil(net.breakEvenMonths)} months.`
                : ".") +
              (best.repaid > 0
                ? ` ${money.format(best.repaid)} of the cashback is left out: it is ${repayText(best.repay)}.`
                : best.repay
                  ? ` The cashback is ${repayText(best.repay)}.`
                  : ""),
        unknown,
      ),
    );
  }
  if (fixed) parts.push(...fixedParts(loan, fixed));
  if (loan.lender) {
    parts.push(
      atLender
        ? el(
            "p",
            {},
            `Best published ${fixed ? "variable " : ""}rate at ${displayName(loan.lender)} for this loan: ${pct(atLender.row.rate)} (${atLender.row.product})`,
            fixed
              ? "."
              : atLender.gap > 0
              ? ` — worth asking them to reprice (${money.format(atLender.annual)}/year` +
                  (atLender.net.annualFee > loan.annualFee ? `; that product charges ${money.format(atLender.net.annualFee)}/year in fees).` : ").")
              : ".",
          )
        : el("p", {}, `${displayName(loan.lender)} publishes no matching variable rate${withOffset}.`),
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
      feesCell(o.row, loan),
      el("td", { class: `num ${o.net.firstYear > 0 ? "save" : ""}` }, money.format(o.net.firstYear)),
      el("td", { class: "num" }, breakEven(o.net, o.row.brand === loan.lender)),
    );
    body.append(tr);
  }
}

// ---------- one lender ----------

let ALL_LENDERS = []; // every brand in the register, including those without home-loan rates
let picked = null;

const termLabel = (months) => (months % 12 === 0 ? `Fixed ${months / 12} yr` : `Fixed ${months} mths`);

function whyNoRates(brand) {
  const info = DATA.brands.find((b) => b.name === brand);
  return info?.error ? "could not be reached at the last update" : "publishes no comparable home-loan rates in this data";
}

function renderLender() {
  const summary = $("#lender-summary");
  const table = $("#lender-table");
  const body = $("#lender-deals tbody");
  body.replaceChildren();
  table.hidden = true;
  if (!picked) return summary.replaceChildren();
  const name = displayName(picked);
  if (!BRANDS.includes(picked)) return summary.replaceChildren(el("p", {}, `${name} ${whyNoRates(picked)}.`));
  const loan = readLoan();
  if (![loan.balance, loan.years, loan.lvr].every((n) => n > 0)) {
    return summary.replaceChildren(el("p", {}, "Fill in balance, years and LVR."));
  }

  const { variable, fixed } = lenderDeals(DATA.rows, loan, picked);
  if (!variable.length && !fixed.length) {
    return summary.replaceChildren(el("p", {}, `${name} publishes no rate that matches this loan.`));
  }
  const parts = [];
  const best = variable[0];
  if (best) {
    parts.push(
      el("p", { class: "headline" }, `Best variable rate at ${name}: `, el("strong", {}, pct(best.rate)), ` (${best.product})`),
    );
    // An empty panel, or one whose lenders publish nothing for this loan, has no rate to compare with.
    const market = checkLoan(DATA.rows, loan, { limit: 1, panel: PANEL }).best?.row;
    if (market) {
      const above = best.rate - market.rate;
      const scope = PANEL ? "on your panel" : "here";
      parts.push(
        el(
          "p",
          { class: "muted" },
          above < 0.005
            ? `That is at or below the lowest matching variable rate of any lender ${scope}.`
            : `${pct(above)} above the lowest matching rate${PANEL ? " on your panel" : ""}, ${pct(market.rate)} at ${displayName(market.brand)}.`,
        ),
      );
    }
  } else {
    parts.push(el("p", {}, `${name} publishes no variable rate that matches this loan; fixed rates are below.`));
  }
  if (fixed.length) {
    const low = fixed.reduce((a, b) => (b.rate < a.rate ? b : a));
    parts.push(el("p", {}, `Lowest fixed rate: ${pct(low.rate)}, ${termLabel(low.fixedMonths).toLowerCase()} (${low.product}).`));
  }
  summary.replaceChildren(...parts);

  const now = loan.rate > 0 ? monthlyRepayment(loan.balance, loan.rate, loan.years, loan.repayment) : null;
  for (const row of [...variable, ...fixed]) {
    const pay = monthlyRepayment(loan.balance, row.rate, loan.years, loan.repayment);
    const saving = now == null ? 0 : now - pay;
    body.append(
      el(
        "tr",
        { class: row === best ? "own" : null },
        el("td", {}, row.type === "FIXED" ? termLabel(row.fixedMonths) : "Variable"),
        el("td", {}, productCell(row)),
        el("td", { class: "num" }, pct(row.rate)),
        el("td", { class: "num" }, pct(row.comparisonRate)),
        el("td", { class: "num" }, money.format(pay)),
        el("td", { class: `num ${saving > 0 ? "save" : ""}` }, saving > 0 ? money.format(saving) : "—"),
      ),
    );
  }
  table.hidden = false;
}

function wireLenderSearch() {
  const input = $("#lender-search");
  const list = $("#lender-options");
  let options = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const highlight = (i) => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute("aria-selected", String(n === i)));
    input.setAttribute("aria-activedescendant", `lender-option-${i}`);
    list.children[i].scrollIntoView({ block: "nearest" });
  };
  const pick = (brand) => {
    picked = brand;
    input.value = displayName(brand);
    close();
    renderLender();
  };
  const open = () => {
    options = suggestLenders(input.value, ALL_LENDERS);
    active = -1;
    input.removeAttribute("aria-activedescendant");
    if (!input.value.trim()) return close();
    list.replaceChildren(
      ...options.map((brand, i) => {
        const li = el(
          "li",
          { role: "option", id: `lender-option-${i}`, "aria-selected": "false" },
          displayName(brand),
          BRANDS.includes(brand) ? "" : el("span", { class: "hint" }, "no rates"),
        );
        // mousedown would blur the input and close the list before the click lands.
        li.addEventListener("mousedown", (e) => e.preventDefault());
        li.addEventListener("click", () => pick(brand));
        return li;
      }),
    );
    if (!options.length) list.append(el("li", { class: "empty", role: "option", "aria-disabled": "true" }, "No lender found"));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };

  input.addEventListener("input", () => {
    picked = null; // the old result no longer matches what is typed
    renderLender();
    open();
  });
  input.addEventListener("focus", () => {
    input.select();
    if (!picked) open();
  });
  input.addEventListener("blur", () => {
    close();
    const typed = picked ? null : resolveLender(input.value, ALL_LENDERS);
    if (typed) pick(typed);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") return close();
    if (e.key === "Enter") {
      if (!list.hidden && options.length) pick(options[Math.max(active, 0)]);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (list.hidden) open();
    if (list.hidden || !options.length) return;
    const step = e.key === "ArrowDown" ? 1 : -1;
    highlight(active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length);
  });
}

// ---------- lender panel ----------

function loadPanel() {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_KEY));
    // Lenders that have left the data are dropped; an unreadable value means every lender.
    return Array.isArray(saved) ? new Set(saved.filter((b) => BRANDS.includes(b))) : null;
  } catch {
    return null;
  }
}

function savePanel() {
  try {
    if (PANEL) localStorage.setItem(PANEL_KEY, JSON.stringify([...PANEL]));
    else localStorage.removeItem(PANEL_KEY);
  } catch {
    // Private browsing or blocked storage: the panel still works until the page is closed.
  }
}

function renderPanelCount() {
  $("#panel-count").textContent = PANEL
    ? `Lender panel: ${PANEL.size} of ${BRANDS.length} lenders`
    : `Lender panel: all ${BRANDS.length} lenders`;
  $("#offers-title").textContent = PANEL
    ? `Lowest variable rates on your panel (${PANEL.size} of ${BRANDS.length} lenders)`
    : "Lowest variable rates across all lenders";
}

function setPanel(brands) {
  // Every lender ticked is stored as "no panel", so lenders added to the data later are included.
  PANEL = brands.length === BRANDS.length ? null : new Set(brands);
  savePanel();
  renderPanelCount();
  renderCheck();
  renderLender();
  if (lastRecords) renderBook(lastRecords);
}

function wirePanel() {
  const list = $("#panel-list");
  const boxes = BRANDS.map((brand) => {
    const box = el("input", { type: "checkbox", value: brand });
    box.checked = !PANEL || PANEL.has(brand);
    list.append(el("label", {}, box, displayName(brand)));
    return box;
  });
  const ticked = () => boxes.filter((b) => b.checked).map((b) => b.value);
  list.addEventListener("change", () => setPanel(ticked()));
  const setAll = (on) => {
    for (const b of boxes) b.checked = on;
    setPanel(ticked());
  };
  $("#panel-all").addEventListener("click", () => setAll(true));
  $("#panel-none").addEventListener("click", () => setAll(false));
  renderPanelCount();
}

// ---------- reference rates ----------

function loadReferences() {
  try {
    return cleanReferences(JSON.parse(localStorage.getItem(REFERENCES_KEY)));
  } catch {
    return {};
  }
}

/**
 * The table that comes with the site, kept as a CSV (see sharedReferences).
 * A site without the file, or with a broken one, has none.
 */
async function loadSharedReferences() {
  try {
    const res = await fetch("data/reference-rates.csv", { cache: "no-cache" });
    return sharedReferences(res.ok ? await res.text() : null, BRANDS);
  } catch {
    return {};
  }
}

function saveReferences() {
  try {
    if (Object.keys(REFERENCES).length) localStorage.setItem(REFERENCES_KEY, JSON.stringify(REFERENCES));
    else localStorage.removeItem(REFERENCES_KEY);
  } catch {
    // Private browsing or blocked storage: the table still works until the page is closed.
  }
}

function renderReferences() {
  const byName = (a, b) => displayName(a).localeCompare(displayName(b));
  const brands = Object.keys(REFERENCES).sort(byName);
  const shared = Object.keys(SHARED_REFERENCES).sort(byName);
  const entered = brands.length ? `${brands.length} lender${brands.length === 1 ? "" : "s"} entered` : "none entered";
  // Why an entry should be looked at again: the lender's variable rates moved after it was
  // made (the data shows that much), or it is old.
  const flag = (brand, entry) => {
    const moved = entryMoves(DATA.moves, brand, entry);
    if (!moved.length) return staleText(entry.updated) ? `This rate is ${staleText(entry.updated).replace(/^no date/, "undated")}.` : "";
    const words = (m) => movedText({ ...m, on: shortDate(m.on) });
    const same = moved.every((m) => words(m) === words(moved[0]));
    const what = same ? words(moved[0]) : moved.map((m) => `${kindLabel(m.kind)} ${words(m)}`).join("; ");
    return `${displayName(brand)}'s ${what}, after this was entered: check it is current.`;
  };
  // A lender's standard rates and each of its products are lines of their own.
  const own = referenceRows(REFERENCES, brands);
  const kept = referenceRows(SHARED_REFERENCES, shared);
  const old = [...own, ...kept].filter((row) => flag(row.brand, row.entry)).length;
  $("#references-count").textContent =
    `Reference rates: ${entered}${shared.length ? `, ${shared.length} from the shared file` : ""}${old ? `, ${old} to check` : ""}`;
  $("#references-table").hidden = !own.length && !kept.length;
  $("#reference-export").disabled = !own.length;
  const line = ({ brand, product, entry }, last) =>
    el(
      "tr",
      {},
      el("td", {}, displayName(brand), product ? ` · ${product}` : "", BRANDS.includes(brand) ? "" : " (not in the data)"),
      ...REFERENCE_KINDS.map(([kind]) => el("td", { class: "num" }, entry[kind] != null ? pct(entry[kind]) : "—")),
      el(
        "td",
        {},
        entry.updated ? shortDate(entry.updated) : "—",
        flag(brand, entry) ? " " : "",
        flag(brand, entry) ? el("span", { class: "tag refi", title: flag(brand, entry) }, "check") : "",
      ),
      el("td", {}, last),
    );
  $("#references-table tbody").replaceChildren(
    ...own.map((row) => line(row, el("button", { type: "button", "data-remove": row.brand, "data-product": row.product ?? "" }, "Remove"))),
    ...kept.map((row) => {
      const source = row.entry.source;
      return line(row, source ? el("a", { href: source, target: "_blank", rel: "noopener" }, "shared file") : "shared file");
    }),
  );
}

/**
 * Put a line in the user's table, or take it out when `row` is null: the lender's standard
 * rates, or those of `product` when one is named. A lender left with no line goes.
 */
function setReference(brand, product, row) {
  const { products = {}, ...standard } = REFERENCES[brand] ?? {};
  const named = { ...products };
  if (product && row) named[product] = row;
  else if (product) delete named[product];
  REFERENCES = cleanReferences({ ...REFERENCES, [brand]: { ...(product ? standard : (row ?? {})), products: named } });
}

const kindLabel = (kind) => REFERENCE_KINDS.find(([k]) => k === kind)?.[1] ?? kind;

/** Where to sign up to be told about moves: the links of data/notify.json, when it has any. */
async function renderNotifyLinks() {
  let links = {};
  try {
    const res = await fetch("data/notify.json", { cache: "no-cache" });
    links = res.ok ? notifyLinks(await res.json()) : {};
  } catch {
    // A site without the file has no links to show.
  }
  const ways = NOTIFY_LINKS.filter(([name]) => name !== "unsubscribe" && links[name]);
  $("#notify-links").hidden = !ways.length;
  if (!ways.length) return;
  const link = (name, label) => el("a", { href: links[name], target: "_blank", rel: "noopener" }, label);
  const parts = ["Be told when a lender moves its variable rates: "];
  ways.forEach(([name, label], i) => parts.push(i ? ", " : "", link(name, label)));
  parts.push(".");
  if (links.subscribe && links.unsubscribe) parts.push(" To stop the emails, ", link("unsubscribe", "leave the email list"), ".");
  $("#notify-links").replaceChildren(...parts);
}

/** Lenders that moved their variable rates together lately: whose reference rates to look up again. */
function renderMoves() {
  const recent = recentMoves(DATA.moves);
  $("#reference-moves").hidden = !recent.length;
  if (!recent.length) return;
  const lenders = new Set(recent.map((m) => m.brand)).size;
  $("#reference-moves-count").textContent = `${lenders} lender${lenders === 1 ? "" : "s"} moved variable rates in the last 90 days`;
  const change = (v) => (v == null ? "—" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`);
  $("#reference-moves-table tbody").replaceChildren(
    ...recent.map((m) =>
      el(
        "tr",
        {},
        el("td", {}, displayName(m.brand)),
        ...REFERENCE_KINDS.map(([kind]) => el("td", { class: "num" }, change(m.kinds[kind]))),
        el("td", {}, m.since && m.since !== m.on ? `${shortDate(m.since)} to ${shortDate(m.on)}` : `by ${shortDate(m.on)}`),
      ),
    ),
  );
}

function wireReferences() {
  renderMoves();
  renderNotifyLinks();
  const select = $("#reference-lender");
  const brands = [...BRANDS].sort((a, b) => displayName(a).localeCompare(displayName(b)));
  select.append(...brands.map((brand) => el("option", { value: brand }, displayName(brand))));
  const input = (kind) => $(`#reference-${kind}`);
  // Blank for the lender's standard rates; a name for one of its products ("Flexi First").
  const product = () => $("#reference-product").value.trim();
  // Choosing a lender, or a product, that is already in the table shows its rates, ready to change.
  const fill = () => {
    const entry = product() ? REFERENCES[select.value]?.products?.[product()] : REFERENCES[select.value];
    for (const [kind] of REFERENCE_KINDS) input(kind).value = entry?.[kind] ?? "";
  };
  const changed = () => {
    saveReferences();
    renderReferences();
    renderCheck();
    if (lastRecords) renderBook(lastRecords);
  };
  select.addEventListener("change", fill);
  $("#reference-product").addEventListener("change", fill);
  const status = (text) => {
    $("#reference-status").textContent = text;
  };
  // The user's own entries, as the shared file is kept: for a spreadsheet, another computer, or the repository.
  $("#reference-export").addEventListener("click", () => download("reference-rates.csv", referencesToCsv(REFERENCES), "text/csv"));
  $("#reference-import").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = ""; // so choosing the same file again reads it again
    if (!file) return;
    let read;
    try {
      read = importReferences(await file.text(), BRANDS);
    } catch {
      status(`${file.name} could not be read: it is not a reference rates CSV (a lender column and a rate column).`);
      return;
    }
    // A lender in the file replaces the same lender here; the others stay.
    const names = Object.keys(read.table);
    Object.assign(REFERENCES, read.table);
    fill();
    changed();
    status(
      `Imported ${names.length} lender${names.length === 1 ? "" : "s"}.` +
        (read.unknown.length ? ` Not in the data, left out: ${read.unknown.join(", ")}.` : "") +
        (read.dropped.length ? ` No usable rate, left out: ${read.dropped.join(", ")}.` : ""),
    );
  });
  $("#reference-save").addEventListener("click", () => {
    status("");
    const entry = {};
    for (const [kind] of REFERENCE_KINDS) {
      const rate = parseFloat(input(kind).value);
      if (rate >= 1 && rate < 20) entry[kind] = rate;
    }
    // Saving with every box empty takes the line out of the table.
    setReference(select.value, product(), Object.keys(entry).length ? { ...entry, updated: isoDay(dayOf(new Date())) } : null);
    changed();
  });
  $("#references-table").addEventListener("click", (e) => {
    const brand = e.target.dataset?.remove;
    if (!brand) return;
    setReference(brand, e.target.dataset.product, null);
    fill();
    changed();
  });
  fill();
  renderReferences();
}

// ---------- client book ----------

const STATUS = {
  expiring: ["Fixed rate ending", "tag expiring"],
  reprice: ["Ask lender to reprice", "tag reprice"],
  refinance: ["Refinance candidate", "tag refi"],
  break: ["Ask for a break-cost quote", "tag breakq"],
  ok: ["OK", "tag ok"],
  fixed: ["Fixed", "tag none"],
  none: ["No match", "tag none"],
  error: ["Fix row", "tag err"],
};
// Statuses that name a product to move to; all but "expiring" also state a saving.
const HAS_TARGET = new Set(["reprice", "refinance", "break", "expiring"]);
const HAS_SAVING = new Set(["reprice", "refinance", "break"]);

// A fixed rate that is ending has a saving only when the rate it would roll to is estimated.
const hasSaving = (r) => HAS_SAVING.has(r.status) || (r.status === "expiring" && r.revert != null && r.annual > 0);

function actionLabel(r) {
  if (r.status !== "expiring") return STATUS[r.status][0];
  return r.daysLeft === 0 ? "Fixed rate ends today" : `Fixed rate ends in ${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}`;
}

function renderBook(records) {
  const threshold = parseFloat($("#threshold").value) || 0;
  const fixedWindowDays = Math.max(0, parseFloat($("#fixed-window").value) || 0);
  const clawbackMonths = Math.max(0, parseFloat($("#clawback-months").value) || 0);
  lastScan = scanBook(records, DATA.rows, BRANDS, {
    threshold,
    panel: PANEL,
    fees: DATA.fees,
    switchCost: switchCost(),
    ...cashbackOptions(),
    references: REFERENCES,
    sharedReferences: SHARED_REFERENCES,
    moves: DATA.moves,
    fixedWindowDays,
    clawbackMonths,
  });
  const body = $("#book tbody");
  body.replaceChildren();
  for (const r of lastScan) {
    const cls = STATUS[r.status][1];
    const target = HAS_TARGET.has(r.status) ? r.target : null;
    const priced = hasSaving(r) ? target : null;
    body.append(
      el(
        "tr",
        {},
        el("td", {}, r.loan.client),
        el("td", {}, r.loan.lender ? displayName(r.loan.lender) : r.loan.lenderInput),
        el("td", { class: "num" }, Number.isFinite(r.loan.balance) ? money.format(r.loan.balance) : "—"),
        el("td", { class: "num" }, Number.isFinite(r.loan.rate) ? pct(r.loan.rate) : "—"),
        el(
          "td",
          {},
          el("span", { class: cls }, actionLabel(r)),
          r.clawback ? " " : "",
          r.clawback ? el("span", { class: "tag clawback" }, "Clawback window") : "",
          r.note ? el("div", { class: "note" }, r.note) : "",
        ),
        el("td", {}, target ? `${displayName(target.row.brand)} · ${target.row.product}` : ""),
        el("td", { class: "num" }, target ? pct(target.row.rate) : ""),
        el("td", { class: "num save" }, r.annual > 0 ? money.format(r.annual) : ""),
        el("td", { class: "num" }, priced ? money.format(priced.net.firstYear) : ""),
        el("td", { class: "num" }, priced ? breakEven(priced.net, priced.row.brand === r.loan.lender) : ""),
      ),
    );
  }
  const flagged = lastScan.filter((r) => r.status === "reprice" || r.status === "refinance");
  const reprice = flagged.filter((r) => r.status === "reprice").length;
  const total = flagged.reduce((s, r) => s + r.annual, 0);
  const errors = lastScan.filter((r) => r.status === "error").length;
  const refi = flagged.filter((r) => r.status === "refinance");
  const refiNet = refi.reduce((s, r) => s + r.target.net.firstYear, 0);
  const expiring = lastScan.filter((r) => r.status === "expiring").length;
  const clawback = lastScan.filter((r) => r.clawback).length;
  const breaks = lastScan.filter((r) => r.status === "break").length;
  $("#book-summary").replaceChildren(
    el(
      "p",
      { class: "headline" },
      `${flagged.length} of ${lastScan.length} clients pay at least ${threshold.toFixed(2)}% more than a published rate${PANEL ? " at their lender or on your panel" : ""}`,
      flagged.length ? ` — ${money.format(total)}/year in total. ${reprice} can start with a repricing request to their current lender.` : ".",
    ),
    refi.length
      ? el(
          "p",
          {},
          `After lender fees${countedCashback() ? ", cashbacks" : ""} and ${money.format(switchCost())} switching costs each, the ${refi.length} refinance ` +
            `candidate${refi.length === 1 ? "" : "s"} net ${money.format(refiNet)} in the first year.`,
        )
      : "",
    expiring
      ? el(
          "p",
          {},
          `${expiring} fixed rate${expiring === 1 ? " ends" : "s end"} within ${fixedWindowDays} days: ` +
            "the target is the variable rate to ask for at rollover." +
            (lastScan.some((r) => r.status === "expiring" && r.revert)
              ? " The saving is against the rate the loan rolls to: the contract's where the file gives one, otherwise an estimate read from the lender's comparison rates."
              : ""),
        )
      : "",
    breaks
      ? el(
          "p",
          {},
          `${breaks} fixed loan${breaks === 1 ? "" : "s"} could be worth breaking: a lower variable rate would repay the ` +
            "estimated break cost before the fixed term ends. The break cost is a rule-of-thumb estimate from the " +
            "lender's current fixed rates; get the lender's quote before advising.",
        )
      : "",
    clawback
      ? el(
          "p",
          {},
          `${clawback} client${clawback === 1 ? "" : "s"} who would have to change lender settled within the last ` +
            `${clawbackMonths} months: check for a commission clawback first.`,
        )
      : "",
    errors ? el("p", { class: "muted" }, `${errors} row(s) need fixing; see "Fix row".`) : "",
  );
  $("#download").disabled = !lastScan.length;
}

/** Fee and net columns of the results CSV; blank where they do not apply or are not published. */
function netCells(r, target) {
  if (!target) return ["", "", "", "", "", "", "", "", "", ""];
  const fees = DATA.fees?.[feeKey(target.row)];
  const staying = target.row.brand === r.loan.lender;
  // No cashback columns for a reprice, or for a move to a sister brand of the current lender.
  const offer = staying || sameGroup(target.row.brand, r.loan.lender) ? null : DATA.cashback?.[feeKey(target.row)];
  const net = target.net;
  const months =
    staying && net.upfront === 0 ? "" : net.breakEvenMonths === Infinity ? "never" : Math.ceil(net.breakEvenMonths);
  // The offer as the chosen channel sees it; with cashbacks not counted, as a broker would.
  const today = new Date();
  const back = cashbackAmount(offer, cashbackMode() || "broker", r.loan, today);
  const directBack = offer && !back && cashbackAmount(offer, "direct", r.loan, today) > 0;
  const tier = cashbackTier(offer, back ? cashbackMode() || "broker" : "direct", r.loan, today);
  return [
    fees ? fees.upfront : "", fees ? fees.annual : "", back || "", directBack ? "yes" : "", tier?.until ?? "",
    tier?.settle ? settleText(tier.settle) : "",
    tier?.repay ? repayText(tier.repay) : "",
    target.repaid > 0 ? Math.round(target.repaid) : "",
    Math.round(net.firstYear), months,
  ];
}

function downloadResults() {
  const head = [
    "client", "lender", "balance", "rate", "action", "target_lender", "target_product", "target_rate", "saving_per_year",
    "lender_fees_upfront", "lender_fees_per_year", "cashback_offer_from", "cashback_direct_only", "cashback_closes", "cashback_settle", "cashback_repayable", "cashback_left_out", "net_first_year", "break_even_months", "fixed_until", "est_revert_rate", "revert_rate_from", "est_break_cost", "clawback_window", "note",
  ];
  const lines = [head.join(",")];
  for (const r of lastScan) {
    const t = HAS_TARGET.has(r.status) ? r.target : null;
    lines.push(
      [
        r.loan.client,
        r.loan.lender ? displayName(r.loan.lender) : r.loan.lenderInput,
        r.loan.balance,
        r.loan.rate,
        actionLabel(r),
        t ? displayName(t.row.brand) : "",
        t ? t.row.product : "",
        t ? t.row.rate : "",
        r.annual ? Math.round(r.annual) : "",
        ...netCells(r, hasSaving(r) ? t : null),
        r.loan.fixedUntil != null ? isoDay(r.loan.fixedUntil) : "",
        r.revert ? r.revert.low : "",
        r.revert ? (r.revert.contract ? "contract" : "estimate") : "",
        r.breakCost != null ? Math.round(r.breakCost) : "",
        r.clawback ? "yes" : "",
        r.note ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  download("rate-review-results.csv", lines.join("\n"), "text/csv");
}

/** Hand the browser a file made on the page. */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  // Some browsers start the download asynchronously; revoking at once can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The sample book writes dates relative to today ("{today+40d}", "{today-9m}") so the demo never goes stale. */
function sampleDates(text, today = new Date()) {
  return text.replace(/\{today([+-]\d+)([dm])\}/g, (_, n, unit) => {
    const months = unit === "m" ? Number(n) : 0;
    const days = unit === "d" ? Number(n) : 0;
    const date = new Date(today.getFullYear(), today.getMonth() + months, today.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
}

// ---------- the file's columns ----------

// Column choices the user made, by header layout: {"client,lender,...": {field: header}}.
const COLUMNS_KEY = "rate-review.columns";
const COLUMNS_KEPT = 8;

let lastRecords = null; // rows under the book's own column names: what the scan reads
let rawRecords = []; // rows as the file has them
let fileHeaders = [];
let columns = {}; // book field -> header of the file, "=value" for every row, or ""

function savedColumns(headers) {
  try {
    return JSON.parse(localStorage.getItem(COLUMNS_KEY))?.[headers.join(",")] ?? {};
  } catch {
    return {};
  }
}

function saveColumns(headers, mapping) {
  try {
    const all = JSON.parse(localStorage.getItem(COLUMNS_KEY)) ?? {};
    const key = headers.join(",");
    delete all[key]; // re-added last, so the oldest layouts are the ones dropped
    all[key] = mapping;
    for (const old of Object.keys(all).slice(0, -COLUMNS_KEPT)) delete all[old];
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(all));
  } catch {
    // Private browsing or storage disabled: the choice lasts until the page is closed.
  }
}

function renderColumns() {
  const box = $("#columns");
  box.hidden = !rawRecords.length;
  if (!rawRecords.length) return;
  const missing = missingColumns(columns);
  const used = BOOK_FIELDS.filter((f) => columns[f.key]).length;
  $("#columns-count").textContent = missing.length ? `${missing.length} to choose` : `${used} matched`;
  const warn = $("#columns-missing");
  warn.hidden = !missing.length;
  warn.textContent = missing.length
    ? `Not found in this file: ${missing.join(", ")}. Choose the column for each, or a value for every row where one is offered.`
    : "";
  if (missing.length) box.open = true;
  const firstValue = (header) => rawRecords.find((rec) => rec[header])?.[header] ?? "";
  $("#columns-list").replaceChildren(
    ...BOOK_FIELDS.map((field) => {
      const select = el(
        "select",
        { "data-field": field.key },
        el("option", { value: "" }, "— not in this file —"),
        ...(field.fill ?? []).map(([value, label]) => el("option", { value }, label)),
        ...fileHeaders.map((h) => el("option", { value: h }, h)),
      );
      select.value = columns[field.key] ?? "";
      const from = columns[field.key];
      const example = from && !from.startsWith("=") ? `e.g. ${firstValue(from) || "(blank)"}` : "";
      return el("label", {}, field.need ? `${field.label} *` : field.label, select, el("span", { class: "eg" }, example));
    }),
  );
}

function rescan() {
  lastRecords = applyColumns(rawRecords, columns);
  renderBook(lastRecords);
}

async function loadBook(text) {
  rawRecords = parseCsv(text);
  fileHeaders = Object.keys(rawRecords[0] ?? {}).filter(Boolean);
  columns = mapColumns(fileHeaders, savedColumns(fileHeaders), rawRecords);
  renderColumns();
  rescan();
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
  // Products an offset account can be linked to. A data file from before this was collected has no list.
  if (DATA.offset) {
    const offset = new Set(DATA.offset);
    for (const row of DATA.rows) row.offset = offset.has(feeKey(row));
  } else {
    $("#offset-needed").disabled = true;
    $("#offset-needed").parentElement.title = "Offset information is not in this data yet.";
  }

  const fetched = new Date(DATA.fetchedAt);
  $("#data-meta").textContent =
    `${DATA.rows.length.toLocaleString()} published rates from ${BRANDS.length} lenders · ` +
    `fetched ${fetched.toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}`;
  const missing = DATA.brands.filter((b) => b.error && !b.products).map((b) => displayName(b.name));
  if (missing.length) $("#coverage").textContent = `Not reachable at fetch time: ${missing.join(", ")}.`;

  const select = $("#lender-select");
  for (const b of BRANDS) select.append(el("option", { value: b }, displayName(b)));

  // Lenders with rates first, so an equal match never puts a card-only brand on top.
  const withoutRates = DATA.brands.map((b) => b.name).filter((n) => !BRANDS.includes(n));
  withoutRates.sort((a, b) => displayName(a).localeCompare(displayName(b)));
  ALL_LENDERS = [...BRANDS, ...withoutRates];
  wireLenderSearch();
  PANEL = loadPanel();
  wirePanel();
  REFERENCES = loadReferences();
  SHARED_REFERENCES = await loadSharedReferences();
  wireReferences();

  $("#loan-form").addEventListener("input", () => {
    renderCheck();
    renderLender();
  });
  $("#tab-check").addEventListener("click", () => selectTab("check"));
  $("#tab-book").addEventListener("click", () => selectTab("book"));
  $("#book-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (file) await loadBook(await file.text());
  });
  $("#load-sample").addEventListener("click", async () => {
    await loadBook(sampleDates(await (await fetch("sample-book.csv")).text()));
  });
  $("#columns-list").addEventListener("change", (e) => {
    const field = e.target.dataset.field;
    if (!field) return;
    columns[field] = e.target.value;
    saveColumns(fileHeaders, columns);
    renderColumns();
    rescan();
  });
  $("#threshold").addEventListener("input", () => lastRecords && renderBook(lastRecords));
  $("#fixed-window").addEventListener("input", () => lastRecords && renderBook(lastRecords));
  $("#clawback-months").addEventListener("input", () => lastRecords && renderBook(lastRecords));
  // One expected stay, shown on both tabs. The form's own listener redraws the one-loan tab.
  $("#stay-months").addEventListener("input", (e) => {
    $("#book-stay-months").value = e.target.value;
    if (lastRecords) renderBook(lastRecords);
  });
  $("#book-stay-months").addEventListener("input", (e) => {
    $("#stay-months").value = e.target.value;
    renderCheck();
    if (lastRecords) renderBook(lastRecords);
  });
  // One switching cost, shown on both tabs.
  $("#book-switch-cost").value = $("#switch-cost").value;
  $("#switch-cost").addEventListener("input", (e) => {
    $("#book-switch-cost").value = e.target.value;
    if (lastRecords) renderBook(lastRecords);
  });
  $("#book-switch-cost").addEventListener("input", (e) => {
    $("#switch-cost").value = e.target.value;
    renderCheck();
    if (lastRecords) renderBook(lastRecords);
  });
  if (!DATA.fees) {
    $("#coverage").textContent += " Lender fees are not in this data yet, so net figures count switching costs only.";
  }
  // One cashback choice, shown on both tabs. The form's own listener redraws the one-loan tab.
  const cashbackModes = [$("#cashback-mode"), $("#book-cashback-mode")];
  for (const mode of cashbackModes) {
    if (!DATA.cashback) {
      mode.disabled = true;
      mode.parentElement.title = "Cashback offers are not in this data yet.";
    }
    mode.addEventListener("change", () => {
      for (const other of cashbackModes) other.value = mode.value;
      renderCheck();
      if (lastRecords) renderBook(lastRecords);
    });
  }
  $("#download").addEventListener("click", downloadResults);
  renderCheck();
}

init().catch((err) => {
  $("#data-meta").textContent = `Could not load rate data: ${err.message}`;
});
