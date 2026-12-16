import {
  BOOK_FIELDS,
  applyColumns,
  cashbackAmount,
  cashbackTier,
  cheaperWithoutOffset,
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
  listPriceAgainst,
  mapColumns,
  missingColumns,
  monthlyRepayment,
  parseCsv,
  marginText,
  parseDate,
  referenceAge,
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
  tierEnds,
} from "./compare.mjs";
import { startAudience, storeAudience, storedAudience, switchedAddress } from "./audience.mjs";
import { LANGUAGES, N_, language, locale, setLanguage, startLanguage, storeLanguage, storedLanguage, t } from "./i18n.mjs";

// Money reads the same in both languages: "$2,548".
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const pct = (n) => (n == null ? "—" : `${n.toFixed(2)}%`);
const $ = (sel) => document.querySelector(sel);

let DATA = null;
let BRANDS = [];
let lastScan = [];
// Lenders the broker can write loans with: a Set of brand names, or null for every lender.
let PANEL = null;
// Panel lenders with no rates in the current data: kept, so they are still ticked when they are back.
let PANEL_AWAY = [];
// "broker" or "borrower": see audience.mjs.
let AUDIENCE = "broker";
const forBorrower = () => AUDIENCE === "borrower";
// A borrower does not see the lender panel or the table of entered reference rates, so one
// filled in earlier in this browser must not change their results unseen.
const activePanel = () => (forBorrower() ? null : PANEL);
const ownReferences = () => (forBorrower() ? {} : REFERENCES);
const PANEL_KEY = "rate-review.panel";
// Lenders' reference rates as the user entered them: {brand: {OO_PI?, OO_IO?, INV_PI?, INV_IO?, updated}}.
let REFERENCES = {};
const REFERENCES_KEY = "rate-review.references";
// The same table as kept in the repository (data/reference-rates.csv), for everyone who opens the site.
let SHARED_REFERENCES = {};
// Why the rates could not be loaded, when they could not.
let loadError = null;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (v != null) node.setAttribute(k, v);
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(String(c ?? "")));
  return node;
}

/** A translated sentence as nodes, the part between <strong> and </strong> as an element. */
const withStrong = (text) => text.split(/<strong>(.*?)<\/strong>/).map((part, i) => (i % 2 ? el("strong", {}, part) : part));

/** A translated sentence as nodes, with `nodes` where it has {name}. */
function around(text, name, nodes) {
  const [before, after = ""] = text.split(`{${name}}`);
  return [before, ...nodes, after];
}

// ---------- language ----------

// What the button offers from each language: the other one, and what the button is called.
const SWITCH = {
  en: { to: "zh", lang: "zh-CN", label: N_("Switch to Chinese") },
  zh: { to: "en", lang: "en-AU", label: N_("Switch to English") },
};

// The English of every marked element and attribute, as index.html has it: read on the
// first pass and kept, so the page can go to Chinese and back.
const ENGLISH = new WeakMap();

/**
 * Put the text index.html holds into the language in use. An element marked data-i18n is
 * text only; one marked data-i18n-html has tags inside, and its translation carries the same
 * ones; data-i18n-attr names the attributes to translate. data-i18n-borrower is the text a
 * borrower gets instead. Text that changes with the data is not marked: the render functions
 * write it.
 */
function translatePage() {
  const english = (node, name, read) => {
    const kept = ENGLISH.get(node) ?? {};
    if (!(name in kept)) kept[name] = read();
    ENGLISH.set(node, kept);
    return kept[name];
  };
  const squeeze = (text) => text.replace(/\s+/g, " ").trim();
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const text = english(node, "text", () => squeeze(node.textContent));
    node.textContent = t((forBorrower() && node.getAttribute("data-i18n-borrower")) || text);
  }
  for (const node of document.querySelectorAll("[data-i18n-html]")) {
    node.innerHTML = t(english(node, "html", () => squeeze(node.innerHTML)));
  }
  for (const node of document.querySelectorAll("[data-i18n-attr]")) {
    for (const name of node.getAttribute("data-i18n-attr").split(",").map((part) => part.trim()).filter(Boolean)) {
      node.setAttribute(name, t(english(node, `@${name}`, () => node.getAttribute(name) ?? "")));
    }
  }
}

/** The button shows the other language under its own name, and says in this one what it does. */
function renderLanguageButton() {
  const other = SWITCH[language()];
  const button = $("#language");
  button.textContent = LANGUAGES[other.to];
  button.setAttribute("lang", other.lang);
  button.setAttribute("aria-label", t(other.label));
}

/** The view of whoever is reading. A borrower has the one-loan check only. */
function renderAudience() {
  document.documentElement.dataset.audience = AUDIENCE;
  for (const button of document.querySelectorAll("#audience button")) {
    button.setAttribute("aria-pressed", String(button.dataset.audience === AUDIENCE));
  }
  if (forBorrower()) selectTab("check");
}

/** The lines index.html starts with, for as long as there are no rates to show. */
function renderWaiting() {
  $("#data-meta").textContent = t("Loading published rates…");
  $("#panel-count").textContent = t("Lender panel: all lenders");
  $("#references-count").textContent = t("Reference rates: {summary}", { summary: t("none entered") });
  $("#offers-title").textContent = t("Lowest variable rates across all lenders");
}

/**
 * The whole page in the language in use: the text of index.html, then everything the
 * render functions wrote, from what is loaded, typed and ticked now. Nothing is fetched.
 */
function renderPage() {
  document.documentElement.lang = locale();
  renderAudience();
  translatePage();
  renderLanguageButton();
  if (!DATA) renderWaiting();
  if (loadError) $("#data-meta").textContent = t("Could not load rate data: {message}", { message: loadError.message });
  if (!DATA || loadError) return;
  renderMeta();
  renderPanelCount();
  renderReferences();
  renderMoves();
  renderNotifyLinks();
  renderReferenceStatus();
  renderCheck();
  renderLender();
  // The column box opens itself when a column is missing: leave it as the user has it.
  const open = $("#columns").open;
  renderColumns();
  $("#columns").open = open;
  // Scanned again from the rows as loaded, so the notes come out in this language.
  if (lastRecords) renderBook(lastRecords);
}

function productCell(row) {
  // Only link to the lender's own https page.
  const name =
    row.url && /^https:\/\//.test(row.url)
      ? el("a", { href: row.url, target: "_blank", rel: "noopener noreferrer" }, row.product)
      : row.product;
  return row.offset ? el("span", {}, name, el("span", { class: "chip" }, t("offset"))) : name;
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
/** "2027-02-28" -> "28 Feb 2027", or the date as the language in use writes it ("2027年2月28日"). */
function shortDate(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  if (language() === "en") return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(locale(), { dateStyle: "long", timeZone: "UTC" });
}

/** What a product's cashback offer means for this loan, in a few words. */
function cashbackText(offer, loan, brand) {
  // Paid for a loan that comes in from outside: not from the lender itself or a sister brand.
  if (sameGroup(brand, loan.lender)) {
    return brand === loan.lender
      ? t("cashback {amount}: not for a loan already with this lender", { amount: cashbackRange(offer) })
      : t("cashback {amount}: not for a loan already with this banking group", { amount: cashbackRange(offer) });
  }
  if (!offer.tiers) {
    // Data from before tiers were read: the range, and who can have it.
    if (directOnly(offer)) return t("cashback {amount}, direct only", { amount: cashbackRange(offer) });
    const amount = cashbackRange(offer.open ?? offer);
    return offer.open && offer.open.max < offer.max
      ? t("cashback {amount} ({direct} direct)", { amount, direct: money.format(offer.max) })
      : t("cashback {amount}", { amount });
  }
  // The data can be some days old: an offer that has closed since is not on offer any more.
  const today = new Date();
  if (offer.tiers.every((tier) => tierClosed(tier, today))) {
    return t("cashback offer closed {date}", { date: shortDate(offer.tiers.map(tierEnds).sort().at(-1)) });
  }
  const direct = cashbackAmount(offer, "direct", loan, today);
  const broker = cashbackAmount(offer, "broker", loan, today);
  const until = cashbackTier(offer, broker ? "broker" : "direct", loan, today)?.until;
  const closes = until ? t(", closes {date}", { date: shortDate(until) }) : "";
  if (!direct) {
    // Between two published tiers (seen: tiers to $499,999 and from $750,000) is not a refusal.
    const floors = offer.tiers.filter((tier) => tier.minLoan != null).map((tier) => tier.minLoan);
    const lvrFits = offer.tiers.some((tier) => tier.maxLvr == null || !(loan.lvr > tier.maxLvr));
    const between = lvrFits && floors.length > 1 && loan.balance >= Math.min(...floors) && loan.balance < Math.max(...floors);
    return between
      ? t("cashback {amount}: no tier published for this loan size", { amount: cashbackRange(offer) })
      : t("cashback {amount}: this loan does not qualify", { amount: cashbackRange(offer) });
  }
  if (!broker) return t("cashback {amount}, direct only", { amount: money.format(direct) }) + closes;
  return (
    (broker === direct
      ? t("cashback {amount}", { amount: money.format(direct) })
      : t("cashback {amount} ({direct} direct)", { amount: money.format(broker), direct: money.format(direct) })) + closes
  );
}

function feesCell(row, loan) {
  // A data file from before fees were collected has no fee map at all; the footer says so.
  if (!DATA.fees) return el("td", { class: "num" }, "—");
  const fees = DATA.fees[feeKey(row)];
  if (!fees) return el("td", { class: "num", title: t("No fee list is published for this product.") }, t("not published"));
  const upfront = `${money.format(fees.upfront)}${fees.more ? "+" : ""}`;
  const text = fees.annual ? t("{upfront} + {annual}/yr", { upfront, annual: money.format(fees.annual) }) : upfront;
  // The fees' names are the lender's own.
  const lines = fees.items.map(([name, amount, kind]) =>
    kind === "yearly" ? t("{name}: {amount} a year", { name, amount: money.format(amount) }) : t("{name}: {amount}", { name, amount: money.format(amount) }),
  );
  if (fees.more) lines.push(t("Plus a fee with no fixed amount published."));
  const cell = el("td", { class: "num", title: lines.join("\n") || t("No set-up or yearly fee listed.") }, text);
  const offer = DATA.cashback?.[feeKey(row)];
  if (offer) {
    // The bank's own conditions: loan size, refinance only, direct applications only.
    cell.append(el("div", { class: "note", title: offer.info.join("\n\n") || t("See the lender's terms.") }, cashbackText(offer, loan, row.brand)));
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
  if (net.breakEvenMonths === Infinity) return t("never");
  return net.breakEvenMonths > 0 ? t("{months} mths", { months: Math.ceil(net.breakEvenMonths) }) : t("at once");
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
  const revert = contractRevert(f.get("revertRate"), { loan, references: ownReferences(), shared: SHARED_REFERENCES });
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
    const after = moved.change
      ? t(" If the reference rate moved with them, the loan rolls to {rate}.", { rate: pct(revert.low + moved.change) })
      : "";
    return (
      t(" {lender}'s {moved}, after that reference rate was entered.", {
        lender: displayName(loan.lender),
        moved: movedText({ ...moved, on: shortDate(moved.on) }),
      }) +
      after +
      // A borrower has no table to enter it in: the contract box takes the figure itself.
      (forBorrower() ? t(" Ask the lender for its current reference rate.") : t(" Check it and enter it again."))
    );
  }
  // A reference rate moves with every rate change: an old entry is used, and flagged.
  if (!staleText(day)) return "";
  const age = referenceAge(day);
  return age == null
    ? t(" That reference rate is undated: check it is current.")
    : t(" That reference rate is {age} days old: check it is current.", { age });
}

/**
 * The rate a fixed loan rolls to when the contract gave it: the figure, the reference rate
 * and margin it was written as, and which table the reference rate came from.
 */
function contractRollText(revert, range) {
  if (revert.reference == null) {
    return t("If nothing is done at the end of the term, the loan rolls to {range} (the rate entered from the contract).", { range });
  }
  const margin = marginText(revert.reference, revert.margin);
  if (!revert.listed) {
    return t("If nothing is done at the end of the term, the loan rolls to {range} (the rate entered from the contract: {margin}).", {
      range,
      margin,
    });
  }
  // An entry with no date has `listed: true`.
  const date = typeof revert.listed === "string" ? shortDate(revert.listed) : null;
  const source = revert.shared
    ? date
      ? t("from the shared file, checked on {date}", { date })
      : t("from the shared file")
    : date
      ? t("you entered on {date}", { date })
      : t("you entered");
  return revert.product
    ? t(
        "If nothing is done at the end of the term, the loan rolls to {range} (the rate entered from the contract: {margin}, with the {product} reference rate {source}).",
        { range, margin, product: revert.product, source },
      )
    : t(
        "If nothing is done at the end of the term, the loan rolls to {range} (the rate entered from the contract: {margin}, with the reference rate {source}).",
        { range, margin, source },
      );
}

function fixedParts(loan, fixed) {
  const { breaking, revert, best, atLender } = fixed;
  const months = Math.round(fixed.monthsLeft);
  const until = isoDay(loan.fixedUntil);
  const away =
    months < 1
      ? t("Fixed until {date}, less than a month away.", { date: until })
      : months === 1
        ? t("Fixed until {date}, 1 month away.", { date: until })
        : t("Fixed until {date}, {months} months away.", { date: until, months });
  const lender = loan.lender ? displayName(loan.lender) : null;
  // The lender's fixed rate today for the term that is left: what the break cost is estimated from.
  const basis = breaking ? { lender, term: termName(breaking.fixedMonths), rate: pct(breaking.rate) } : null;
  const cost = !lender
    ? t(" Choose the current lender to estimate the break cost and the rate the loan would roll to.")
    : !breaking
      ? t(" {lender} publishes no matching fixed rate, so the break cost cannot be estimated.", { lender })
      : breaking.cost > 0
        ? t(" Leaving now would cost about {cost} in break costs (estimate: {lender}'s {term} fixed rate is now {rate}).", {
            cost: money.format(breaking.cost),
            ...basis,
          })
        : t(" No break cost is expected ({lender}'s {term} fixed rate is now {rate}).", basis);
  const parts = [el("p", {}, away, cost)];
  if (best && best.gap > 0) {
    const to = displayName(best.row.brand);
    const ahead = { lender: to, amount: money.format(best.termNet) };
    const behind = { lender: to, amount: money.format(-best.termNet) };
    parts.push(
      el(
        "p",
        { class: best.termNet > 0 ? "good" : null },
        best.termNet > 0
          ? breaking
            ? t("Moving to {lender} now leaves about {amount} by the end of the fixed term, after the break cost, fees and switching costs.", ahead)
            : t("Moving to {lender} now leaves about {amount} by the end of the fixed term, after fees and switching costs.", ahead)
          : breaking
            ? t("Moving to {lender} now does not pay: about {amount} behind by the end of the fixed term, after the break cost, fees and switching costs.", behind)
            : t("Moving to {lender} now does not pay: about {amount} behind by the end of the fixed term, after fees and switching costs.", behind),
        breaking ? "" : t(" The break cost is not counted."),
      ),
    );
  }
  if (loan.revertUnread) {
    parts.push(
      el(
        "p",
        {},
        loan.revertMargin != null
          ? t("The rate entered for after the fixed term gives a margin but no reference rate.")
          : t("The rate entered for after the fixed term could not be read."),
        forBorrower()
          ? t(" Write the figure (\"7.49\") or the reference rate and the margin (\"8.77 less 1.20\").")
          : t(" Write the figure (\"7.49\") or the reference rate and the margin (\"8.77 less 1.20\"), or enter the lender under \"Reference rates\" above."),
        revert ? t(" The estimate is used instead.") : "",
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
          ? contractRollText(revert, range) + referenceWarning(loan, revert)
          : t("If nothing is done at the end of the term, the loan is estimated to roll to {range} (read from {lender}'s comparison rates).", {
              range,
              lender,
            }),
        ask
          ? t(" Asking for {rate} at rollover instead is worth about {amount}/year.", {
              rate: pct(atLender.row.rate),
              amount: money.format(ask.annual),
            })
          : "",
      ),
    );
  }
  parts.push(
    el(
      "p",
      { class: "muted" },
      breaking
        ? t("The break cost is a rule of thumb, not the lender's quote. Net first year and break-even below include it and count only the months left on the fixed term.")
        : t("Net first year and break-even below leave out the break cost and count only the months left on the fixed term."),
    ),
  );
  return parts;
}

/** What the best offer leaves once fees, switching costs and any cashback are counted. */
function afterFeesText(best) {
  const net = best.net;
  if (net.breakEvenMonths === Infinity) {
    return t("After fees there is no saving: that product's {fees}/year in fees outweighs the lower rate.", { fees: money.format(net.annualFee) });
  }
  const sums = {
    cashback: money.format(net.cashback),
    firstYear: money.format(net.firstYear),
    cost: money.format(net.upfront - net.cashback),
    months: Math.ceil(net.breakEvenMonths),
  };
  const first =
    net.breakEvenMonths > 0
      ? net.cashback
        ? t("After fees and a {cashback} cashback: {firstYear} in the first year; the {cost} it costs to switch after the cashback is recovered in {months} months.", sums)
        : t("After fees: {firstYear} in the first year; the {cost} it costs to switch is recovered in {months} months.", sums)
      : net.cashback
        ? t("After fees and a {cashback} cashback: {firstYear} in the first year.", sums)
        : t("After fees: {firstYear} in the first year.", sums);
  // A cashback that goes back if the loan leaves early: how much of it was left out, or that it can.
  const repay =
    best.repaid > 0
      ? t(" {amount} of the cashback is left out: it is {terms}.", { amount: money.format(best.repaid), terms: repayText(best.repay) })
      : best.repay
        ? t(" The cashback is {terms}.", { terms: repayText(best.repay) })
        : "";
  return first + repay;
}

function renderCheck() {
  const loan = readLoan();
  const panel = activePanel();
  const summary = $("#check-summary");
  const body = $("#offers tbody");
  body.replaceChildren();
  if (![loan.rate, loan.balance, loan.years, loan.lvr].every((n) => n > 0)) {
    summary.replaceChildren(el("p", {}, t("Fill in rate, balance, years and LVR.")));
    return;
  }
  const costs = { fees: DATA.fees, switchCost: switchCost(), ...cashbackOptions() };
  // A fixed term still running: leaving has a break cost, and only the months left count.
  const fixedDays = loan.fixedUntil == null ? 0 : loan.fixedUntil - dayOf(new Date());
  const options = { limit: 12, panel, ...costs };
  const fixed = fixedDays > 0 ? checkFixedLoan(DATA.rows, loan, fixedDays, options) : null;
  const { offers, best, atLender } = fixed ?? checkLoan(DATA.rows, loan, options);
  const now = monthlyRepayment(loan.balance, loan.rate, loan.years, loan.repayment);
  const parts = [];
  if (!best) {
    parts.push(
      el(
        "p",
        {},
        loan.offset
          ? panel
            ? t("No published variable rate with an offset account on your panel matches this loan.")
            : t("No published variable rate with an offset account matches this loan.")
          : panel
            ? t("No published variable rate on your panel matches this loan.")
            : t("No published variable rate matches this loan."),
      ),
    );
  } else if (best.gap <= 0) {
    const rates = { rate: pct(loan.rate), lowest: pct(best.row.rate) };
    parts.push(
      el(
        "p",
        { class: "good" },
        panel
          ? t("{rate} is at or below the lowest matching published rate on your panel ({lowest}).", rates)
          : t("{rate} is at or below the lowest matching published rate ({lowest}).", rates),
      ),
    );
  } else {
    const lowest = {
      rate: pct(best.row.rate),
      lender: displayName(best.row.brand),
      gap: pct(best.gap),
      monthly: money.format(best.monthly),
      annual: money.format(best.annual),
    };
    parts.push(
      el(
        "p",
        { class: "headline" },
        ...withStrong(
          loan.offset
            ? panel
              ? t("Lowest matching rate with an offset account on your panel: {rate} at {lender} — <strong>{gap} lower</strong>, about {monthly}/month or {annual}/year.", lowest)
              : t("Lowest matching rate with an offset account: {rate} at {lender} — <strong>{gap} lower</strong>, about {monthly}/month or {annual}/year.", lowest)
            : panel
              ? t("Lowest matching rate on your panel: {rate} at {lender} — <strong>{gap} lower</strong>, about {monthly}/month or {annual}/year.", lowest)
              : t("Lowest matching rate: {rate} at {lender} — <strong>{gap} lower</strong>, about {monthly}/month or {annual}/year.", lowest),
        ),
      ),
    );
    const net = best.net;
    const unknown = net.feesKnown || !DATA.fees ? "" : t(" The lender publishes no fee list for this product.");
    if (!fixed) parts.push(el("p", {}, afterFeesText(best), unknown));
  }
  if (fixed) parts.push(...fixedParts(loan, fixed));
  if (loan.lender) {
    const lender = displayName(loan.lender);
    const own = atLender ? { lender, rate: pct(atLender.row.rate), product: atLender.row.product } : null;
    parts.push(
      atLender
        ? el(
            "p",
            {},
            fixed
              ? t("Best published variable rate at {lender} for this loan: {rate} ({product}).", own)
              : !(atLender.gap > 0)
                ? t("Best published rate at {lender} for this loan: {rate} ({product}).", own)
                : atLender.net.annualFee > loan.annualFee
                  ? t(
                      "Best published rate at {lender} for this loan: {rate} ({product}) — worth asking them to reprice ({annual}/year; that product charges {fees}/year in fees).",
                      { ...own, annual: money.format(atLender.annual), fees: money.format(atLender.net.annualFee) },
                    )
                  : t("Best published rate at {lender} for this loan: {rate} ({product}) — worth asking them to reprice ({annual}/year).", {
                      ...own,
                      annual: money.format(atLender.annual),
                    }),
          )
        : el(
            "p",
            {},
            loan.offset
              ? t("{lender} publishes no matching variable rate with an offset account.", { lender })
              : t("{lender} publishes no matching variable rate.", { lender }),
          ),
    );
    parts.push(...lenderNotes(loan, loan.lender, atLender?.row));
  }
  parts.push(el("p", { class: "muted" }, t("Current repayment ≈ {amount}/month.", { amount: money.format(now) })));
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

const termLabel = (months) =>
  months % 12 === 0 ? t("Fixed {years} yr", { years: months / 12 }) : t("Fixed {months} mths", { months });

function whyNoRates(brand) {
  const info = DATA.brands.find((b) => b.name === brand);
  const lender = displayName(brand);
  return info?.error
    ? t("{lender} could not be reached at the last update.", { lender })
    : t("{lender} publishes no comparable home-loan rates in this data.", { lender });
}

/** What to know about a lender's published rate: a cheaper product without offset, a list price. */
function lenderNotes(loan, brand, best) {
  const lender = displayName(brand);
  const notes = [];
  const hidden = cheaperWithoutOffset(DATA.rows, loan, brand);
  if (hidden) {
    const at = { lender, rate: pct(hidden.rate), product: hidden.product };
    const text = best
      ? t("Without an offset account {lender} has a lower rate: <strong>{rate}</strong> ({product}).", at)
      : t("Without an offset account {lender} has a variable rate of <strong>{rate}</strong> ({product}).", at);
    notes.push(el("p", { class: "callout" }, ...withStrong(text)));
  }
  const middle = best ? listPriceAgainst(DATA.rows, loan, best.rate) : null;
  if (middle != null) {
    notes.push(
      el(
        "p",
        { class: "callout" },
        t("{rate} is well above the middle of the market for this loan ({middle}), so it may be the price before discounts. Ask {lender} what it would really charge before you compare.", {
          rate: pct(best.rate),
          middle: pct(middle),
          lender,
        }),
      ),
    );
  }
  return notes;
}

function renderLender() {
  const summary = $("#lender-summary");
  const table = $("#lender-table");
  const body = $("#lender-deals tbody");
  body.replaceChildren();
  table.hidden = true;
  if (!picked) return summary.replaceChildren();
  const name = displayName(picked);
  if (!BRANDS.includes(picked)) return summary.replaceChildren(el("p", {}, whyNoRates(picked)));
  const loan = readLoan();
  const panel = activePanel();
  if (![loan.balance, loan.years, loan.lvr].every((n) => n > 0)) {
    return summary.replaceChildren(el("p", {}, t("Fill in balance, years and LVR.")));
  }

  const { variable, fixed } = lenderDeals(DATA.rows, loan, picked);
  if (!variable.length && !fixed.length) {
    return summary.replaceChildren(
      el("p", {}, t("{lender} publishes no rate that matches this loan.", { lender: name })),
      ...lenderNotes(loan, picked, null),
    );
  }
  const parts = [];
  const best = variable[0];
  if (best) {
    parts.push(
      el(
        "p",
        { class: "headline" },
        ...withStrong(
          t("Best variable rate at {lender}: <strong>{rate}</strong> ({product})", { lender: name, rate: pct(best.rate), product: best.product }),
        ),
      ),
    );
    // An empty panel, or one whose lenders publish nothing for this loan, has no rate to compare with.
    const market = checkLoan(DATA.rows, loan, { limit: 1, panel }).best?.row;
    if (market) {
      const above = best.rate - market.rate;
      const lowest = { above: pct(above), rate: pct(market.rate), lender: displayName(market.brand) };
      parts.push(
        el(
          "p",
          { class: "muted" },
          above < 0.005
            ? panel
              ? t("That is at or below the lowest matching variable rate of any lender on your panel.")
              : t("That is at or below the lowest matching variable rate of any lender here.")
            : panel
              ? t("{above} above the lowest matching rate on your panel, {rate} at {lender}.", lowest)
              : t("{above} above the lowest matching rate, {rate} at {lender}.", lowest),
        ),
      );
    }
  } else {
    parts.push(el("p", {}, t("{lender} publishes no variable rate that matches this loan; fixed rates are below.", { lender: name })));
  }
  parts.push(...lenderNotes(loan, picked, best));
  if (fixed.length) {
    const low = fixed.reduce((a, b) => (b.rate < a.rate ? b : a));
    parts.push(
      el(
        "p",
        {},
        t("Lowest fixed rate: {rate}, {term} ({product}).", {
          rate: pct(low.rate),
          term: termLabel(low.fixedMonths).toLowerCase(),
          product: low.product,
        }),
      ),
    );
  }
  if (best) {
    parts.push(el("p", { class: "muted" }, t("These are published rates. A bank can often go lower for one customer, so ask for its price before you decide.")));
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
        el("td", {}, row.type === "FIXED" ? termLabel(row.fixedMonths) : t("Variable")),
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
          BRANDS.includes(brand) ? "" : el("span", { class: "hint" }, t("no rates")),
        );
        // mousedown would blur the input and close the list before the click lands.
        li.addEventListener("mousedown", (e) => e.preventDefault());
        li.addEventListener("click", () => pick(brand));
        return li;
      }),
    );
    if (!options.length) list.append(el("li", { class: "empty", role: "option", "aria-disabled": "true" }, t("No lender found")));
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
    if (!Array.isArray(saved)) return null; // an unreadable value means every lender
    PANEL_AWAY = saved.filter((b) => !BRANDS.includes(b));
    return new Set(saved.filter((b) => BRANDS.includes(b)));
  } catch {
    return null;
  }
}

function savePanel() {
  try {
    if (PANEL) localStorage.setItem(PANEL_KEY, JSON.stringify([...PANEL, ...PANEL_AWAY]));
    else localStorage.removeItem(PANEL_KEY);
  } catch {
    // Private browsing or blocked storage: the panel still works until the page is closed.
  }
}

function renderPanelCount() {
  const counts = { count: PANEL?.size, total: BRANDS.length };
  $("#panel-count").textContent = PANEL
    ? t("Lender panel: {count} of {total} lenders", counts)
    : t("Lender panel: all {total} lenders", counts);
  $("#offers-title").textContent = activePanel()
    ? t("Lowest variable rates on your panel ({count} of {total} lenders)", counts)
    : t("Lowest variable rates across all lenders");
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
    PANEL_AWAY = [];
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
  const entered = !brands.length
    ? t("none entered")
    : brands.length === 1
      ? t("{count} lender entered", { count: brands.length })
      : t("{count} lenders entered", { count: brands.length });
  // Why an entry should be looked at again: the lender's variable rates moved after it was
  // made (the data shows that much), or it is old.
  const flag = (brand, entry) => {
    const moved = entryMoves(DATA.moves, brand, entry);
    if (!moved.length) {
      if (!staleText(entry.updated)) return "";
      const age = referenceAge(entry.updated);
      return age == null ? t("This rate is undated: check it is current.") : t("This rate is {age} days old: check it is current.", { age });
    }
    const words = (m) => movedText({ ...m, on: shortDate(m.on) });
    const same = moved.every((m) => words(m) === words(moved[0]));
    const what = same ? words(moved[0]) : moved.map((m) => t("{kind} {moved}", { kind: kindLabel(m.kind), moved: words(m) })).join(t("; "));
    return t("{lender}'s {moved}, after this was entered: check it is current.", { lender: displayName(brand), moved: what });
  };
  // A lender's standard rates and each of its products are lines of their own.
  const own = referenceRows(REFERENCES, brands);
  const kept = referenceRows(SHARED_REFERENCES, shared);
  const old = [...own, ...kept].filter((row) => flag(row.brand, row.entry)).length;
  $("#references-count").textContent = t("Reference rates: {summary}", {
    summary:
      entered +
      (shared.length ? t(", {count} from the shared file", { count: shared.length }) : "") +
      (old ? t(", {count} to check", { count: old }) : ""),
  });
  $("#references-table").hidden = !own.length && !kept.length;
  $("#reference-export").disabled = !own.length;
  const line = ({ brand, product, entry }, last) =>
    el(
      "tr",
      {},
      el("td", {}, displayName(brand), product ? ` · ${product}` : "", BRANDS.includes(brand) ? "" : t(" (not in the data)")),
      ...REFERENCE_KINDS.map(([kind]) => el("td", { class: "num" }, entry[kind] != null ? pct(entry[kind]) : "—")),
      el(
        "td",
        {},
        entry.updated ? shortDate(entry.updated) : "—",
        flag(brand, entry) ? " " : "",
        flag(brand, entry) ? el("span", { class: "tag refi", title: flag(brand, entry) }, t("check")) : "",
      ),
      el("td", {}, last),
    );
  $("#references-table tbody").replaceChildren(
    ...own.map((row) => line(row, el("button", { type: "button", "data-remove": row.brand, "data-product": row.product ?? "" }, t("Remove")))),
    ...kept.map((row) => {
      const source = row.entry.source;
      return line(row, source ? el("a", { href: source, target: "_blank", rel: "noopener" }, t("shared file")) : t("shared file"));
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

// The names of REFERENCE_KINDS are English: through t() where one is shown.
const kindLabel = (kind) => t(REFERENCE_KINDS.find(([k]) => k === kind)?.[1] ?? kind);

// Where to sign up to be told about moves: the usable links of data/notify.json.
let NOTIFY = {};

/** The links of data/notify.json, read once; a site without the file has none. */
async function loadNotifyLinks() {
  try {
    const res = await fetch("data/notify.json", { cache: "no-cache" });
    return res.ok ? notifyLinks(await res.json()) : {};
  } catch {
    return {};
  }
}

/** Where to sign up to be told about moves, when there is anywhere. */
function renderNotifyLinks() {
  const links = NOTIFY;
  const ways = NOTIFY_LINKS.filter(([name]) => name !== "unsubscribe" && links[name]);
  $("#notify-links").hidden = !ways.length;
  if (!ways.length) return;
  // The names of NOTIFY_LINKS are English too.
  const link = (name, label) => el("a", { href: links[name], target: "_blank", rel: "noopener" }, t(label));
  const parts = around(
    t("Be told when a lender moves its variable rates: {ways}."),
    "ways",
    ways.flatMap(([name, label], i) => [i ? t(", ") : "", link(name, label)]),
  );
  if (links.subscribe && links.unsubscribe) {
    parts.push(...around(t(" To stop the emails, {link}."), "link", [link("unsubscribe", N_("leave the email list"))]));
  }
  $("#notify-links").replaceChildren(...parts);
}

// What the line beside the reference rates buttons says, as a function so that it can be
// said again in the other language; null when it says nothing.
let referenceStatus = null;

function renderReferenceStatus() {
  $("#reference-status").textContent = referenceStatus ? referenceStatus() : "";
}

/** Lenders that moved their variable rates together lately: whose reference rates to look up again. */
function renderMoves() {
  const recent = recentMoves(DATA.moves);
  $("#reference-moves").hidden = !recent.length;
  if (!recent.length) return;
  const lenders = new Set(recent.map((m) => m.brand)).size;
  $("#reference-moves-count").textContent =
    lenders === 1
      ? t("{count} lender moved variable rates in the last 90 days", { count: lenders })
      : t("{count} lenders moved variable rates in the last 90 days", { count: lenders });
  const change = (v) => (v == null ? "—" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`);
  $("#reference-moves-table tbody").replaceChildren(
    ...recent.map((m) =>
      el(
        "tr",
        {},
        el("td", {}, displayName(m.brand)),
        ...REFERENCE_KINDS.map(([kind]) => el("td", { class: "num" }, change(m.kinds[kind]))),
        el(
          "td",
          {},
          m.since && m.since !== m.on ? t("{from} to {to}", { from: shortDate(m.since), to: shortDate(m.on) }) : t("by {date}", { date: shortDate(m.on) }),
        ),
      ),
    ),
  );
}

function wireReferences() {
  renderMoves();
  // Not waited for: the links appear when the file arrives.
  loadNotifyLinks().then((links) => {
    NOTIFY = links;
    renderNotifyLinks();
  });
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
  const status = (say) => {
    referenceStatus = say;
    renderReferenceStatus();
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
      status(() => t("{file} could not be read: it is not a reference rates CSV (a lender column and a rate column).", { file: file.name }));
      return;
    }
    // A lender in the file replaces the same lender here; the others stay.
    const names = Object.keys(read.table);
    Object.assign(REFERENCES, read.table);
    fill();
    changed();
    status(
      () =>
        (names.length === 1 ? t("Imported {count} lender.", { count: names.length }) : t("Imported {count} lenders.", { count: names.length })) +
        (read.unknown.length ? t(" Not in the data, left out: {lenders}.", { lenders: read.unknown.join(t(", ")) }) : "") +
        (read.dropped.length ? t(" No usable rate, left out: {lenders}.", { lenders: read.dropped.join(t(", ")) }) : ""),
    );
  });
  $("#reference-save").addEventListener("click", () => {
    status(null);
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

// What to do about a loan, and how its tag looks. The names are English: actionLabel puts
// them in the language in use.
const STATUS = {
  expiring: [N_("Fixed rate ending"), "tag expiring"],
  reprice: [N_("Ask lender to reprice"), "tag reprice"],
  refinance: [N_("Refinance candidate"), "tag refi"],
  break: [N_("Ask for a break-cost quote"), "tag breakq"],
  ok: [N_("OK"), "tag ok"],
  fixed: [N_("Fixed"), "tag none"],
  none: [N_("No match"), "tag none"],
  error: [N_("Fix row"), "tag err"],
};
// Statuses that name a product to move to; all but "expiring" also state a saving.
const HAS_TARGET = new Set(["reprice", "refinance", "break", "expiring"]);
const HAS_SAVING = new Set(["reprice", "refinance", "break"]);

// A fixed rate that is ending has a saving only when the rate it would roll to is estimated.
const hasSaving = (r) => HAS_SAVING.has(r.status) || (r.status === "expiring" && r.revert != null && r.annual > 0);

function actionLabel(r) {
  if (r.status !== "expiring") return t(STATUS[r.status][0]);
  if (r.daysLeft === 0) return t("Fixed rate ends today");
  return r.daysLeft === 1 ? t("Fixed rate ends in {days} day", { days: r.daysLeft }) : t("Fixed rate ends in {days} days", { days: r.daysLeft });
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
          r.clawback ? el("span", { class: "tag clawback" }, t("Clawback window")) : "",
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
  const paying = {
    flagged: flagged.length,
    total: lastScan.length,
    threshold: threshold.toFixed(2),
    saving: money.format(total),
    reprice,
  };
  const netting = { costs: money.format(switchCost()), count: refi.length, net: money.format(refiNet) };
  $("#book-summary").replaceChildren(
    el(
      "p",
      { class: "headline" },
      flagged.length
        ? PANEL
          ? t(
              "{flagged} of {total} clients pay at least {threshold}% more than a published rate at their lender or on your panel — {saving}/year in total. {reprice} can start with a repricing request to their current lender.",
              paying,
            )
          : t(
              "{flagged} of {total} clients pay at least {threshold}% more than a published rate — {saving}/year in total. {reprice} can start with a repricing request to their current lender.",
              paying,
            )
        : PANEL
          ? t("{flagged} of {total} clients pay at least {threshold}% more than a published rate at their lender or on your panel.", paying)
          : t("{flagged} of {total} clients pay at least {threshold}% more than a published rate.", paying),
    ),
    refi.length
      ? el(
          "p",
          {},
          countedCashback()
            ? refi.length === 1
              ? t("After lender fees, cashbacks and {costs} switching costs each, the {count} refinance candidate net {net} in the first year.", netting)
              : t("After lender fees, cashbacks and {costs} switching costs each, the {count} refinance candidates net {net} in the first year.", netting)
            : refi.length === 1
              ? t("After lender fees and {costs} switching costs each, the {count} refinance candidate net {net} in the first year.", netting)
              : t("After lender fees and {costs} switching costs each, the {count} refinance candidates net {net} in the first year.", netting),
        )
      : "",
    expiring
      ? el(
          "p",
          {},
          (expiring === 1
            ? t("{count} fixed rate ends within {days} days: the target is the variable rate to ask for at rollover.", { count: expiring, days: fixedWindowDays })
            : t("{count} fixed rates end within {days} days: the target is the variable rate to ask for at rollover.", { count: expiring, days: fixedWindowDays })) +
            (lastScan.some((r) => r.status === "expiring" && r.revert)
              ? t(" The saving is against the rate the loan rolls to: the contract's where the file gives one, otherwise an estimate read from the lender's comparison rates.")
              : ""),
        )
      : "",
    breaks
      ? el(
          "p",
          {},
          breaks === 1
            ? t(
                "{count} fixed loan could be worth breaking: a lower variable rate would repay the estimated break cost before the fixed term ends. The break cost is a rule-of-thumb estimate from the lender's current fixed rates; get the lender's quote before advising.",
                { count: breaks },
              )
            : t(
                "{count} fixed loans could be worth breaking: a lower variable rate would repay the estimated break cost before the fixed term ends. The break cost is a rule-of-thumb estimate from the lender's current fixed rates; get the lender's quote before advising.",
                { count: breaks },
              ),
        )
      : "",
    clawback
      ? el(
          "p",
          {},
          clawback === 1
            ? t("{count} client who would have to change lender settled within the last {months} months: check for a commission clawback first.", {
                count: clawback,
                months: clawbackMonths,
              })
            : t("{count} clients who would have to change lender settled within the last {months} months: check for a commission clawback first.", {
                count: clawback,
                months: clawbackMonths,
              }),
        )
      : "",
    errors ? el("p", { class: "muted" }, t("{count} row(s) need fixing; see \"Fix row\".", { count: errors })) : "",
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
  // The column names and the values a spreadsheet filters on ("yes", "never", "contract",
  // "estimate") are the same in both languages; the action and the note are as on screen.
  for (const r of lastScan) {
    const target = HAS_TARGET.has(r.status) ? r.target : null;
    lines.push(
      [
        r.loan.client,
        r.loan.lender ? displayName(r.loan.lender) : r.loan.lenderInput,
        r.loan.balance,
        r.loan.rate,
        actionLabel(r),
        target ? displayName(target.row.brand) : "",
        target ? target.row.product : "",
        target ? target.row.rate : "",
        r.annual ? Math.round(r.annual) : "",
        ...netCells(r, hasSaving(r) ? target : null),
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
  // The mark tells Excel the file is UTF-8: the action and the note can be Chinese.
  download("rate-review-results.csv", `\ufeff${lines.join("\n")}`, "text/csv");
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
  $("#columns-count").textContent = missing.length ? t("{count} to choose", { count: missing.length }) : t("{count} matched", { count: used });
  const warn = $("#columns-missing");
  warn.hidden = !missing.length;
  // missingColumns gives the fields' names in the language in use.
  warn.textContent = missing.length
    ? t("Not found in this file: {fields}. Choose the column for each, or a value for every row where one is offered.", {
        fields: missing.join(t(", ")),
      })
    : "";
  if (missing.length) box.open = true;
  const firstValue = (header) => rawRecords.find((rec) => rec[header])?.[header] ?? "";
  $("#columns-list").replaceChildren(
    ...BOOK_FIELDS.map((field) => {
      const select = el(
        "select",
        { "data-field": field.key },
        el("option", { value: "" }, t("— not in this file —")),
        ...(field.fill ?? []).map(([value, label]) => el("option", { value }, t(label))),
        ...fileHeaders.map((h) => el("option", { value: h }, h)),
      );
      select.value = columns[field.key] ?? "";
      const from = columns[field.key];
      const example = from && !from.startsWith("=") ? t("e.g. {value}", { value: firstValue(from) || t("(blank)") }) : "";
      // The fields' names in BOOK_FIELDS are English.
      return el("label", {}, field.need ? `${t(field.label)} *` : t(field.label), select, el("span", { class: "eg" }, example));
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
  for (const tab of ["check", "book"]) {
    $(`#tab-${tab}`).setAttribute("aria-selected", String(tab === name));
    $(`#panel-${tab}`).hidden = tab !== name;
  }
}

/**
 * What the page says about the data file itself: the line under the title, the footer, and
 * why a control is switched off when the file is from before that part was collected.
 */
function renderMeta() {
  const fetched = new Date(DATA.fetchedAt);
  $("#data-meta").textContent = t("{rates} published rates from {lenders} lenders · fetched {when}", {
    rates: DATA.rows.length.toLocaleString(),
    lenders: BRANDS.length,
    when: fetched.toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }),
  });
  const missing = DATA.brands.filter((b) => b.error && !b.products).map((b) => displayName(b.name));
  $("#coverage").textContent =
    (missing.length ? t("Not reachable at fetch time: {lenders}.", { lenders: missing.join(t(", ")) }) : "") +
    (DATA.fees ? "" : t(" Lender fees are not in this data yet, so net figures count switching costs only."));
  if (!DATA.offset) $("#offset-needed").parentElement.title = t("Offset information is not in this data yet.");
  if (!DATA.cashback) {
    for (const mode of [$("#cashback-mode"), $("#book-cashback-mode")]) mode.parentElement.title = t("Cashback offers are not in this data yet.");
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
  }
  renderMeta();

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
  // One cashback choice, shown on both tabs. The form's own listener redraws the one-loan tab.
  const cashbackModes = [$("#cashback-mode"), $("#book-cashback-mode")];
  for (const mode of cashbackModes) {
    if (!DATA.cashback) mode.disabled = true;
    mode.addEventListener("change", () => {
      for (const other of cashbackModes) other.value = mode.value;
      renderCheck();
      if (lastRecords) renderBook(lastRecords);
    });
  }
  $("#download").addEventListener("click", downloadResults);
  renderCheck();
}

/** A choice made on the page replaces the one in the address, which would win on a reload. */
const keepInAddress = (name, value) => history.replaceState(history.state, "", switchedAddress(location.href, name, value));

// The language first, so that nothing is shown in the wrong one: the address's ?lang=, else
// the one chosen before in this browser, else the browser's own.
AUDIENCE = startAudience({ search: location.search, stored: storedAudience() });
setLanguage(startLanguage({ search: location.search, stored: storedLanguage(), browser: navigator.languages }));
renderPage();
$("#language").addEventListener("click", () => {
  storeLanguage(setLanguage(SWITCH[language()].to));
  keepInAddress("lang", language());
  renderPage();
});

$("#audience").addEventListener("click", (e) => {
  const chosen = e.target.dataset.audience;
  if (!chosen || chosen === AUDIENCE) return;
  AUDIENCE = chosen;
  storeAudience(chosen);
  keepInAddress("for", chosen);
  renderPage();
});

init().catch((err) => {
  loadError = err;
  renderPage();
});
