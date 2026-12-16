// The two languages: every text the page can show has a Chinese translation, and the
// translations keep the values and tags of the English they stand for.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { BOOK_FIELDS, REFERENCE_KINDS, parseCsv, scanBook } from "../site/compare.mjs";
import { LANGUAGES, N_, TRANSLATIONS, language, locale, setLanguage, startLanguage, t } from "../site/i18n.mjs";
import { startAudience, switchedAddress } from "../site/audience.mjs";
import ZH_LOGIC from "../site/lang/zh-logic.mjs";
import ZH_PAGE from "../site/lang/zh-page.mjs";

const read = (path) => readFileSync(new URL(`../site/${path}`, import.meta.url), "utf8");
const collapse = (text) => text.replace(/\s+/g, " ").trim();
const decode = (text) =>
  text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[name]);

/** The literal first arguments of t(...) and N_(...) in a source file. */
function codeKeys(source) {
  const keys = [];
  const call = /(?<![\w.$])(?:t|N_)\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`)/g;
  for (const [, literal] of source.matchAll(call)) {
    keys.push(literal.startsWith('"') ? JSON.parse(literal) : literal.slice(1, -1).replace(/\\(.)/g, "$1"));
  }
  return keys;
}

/** The texts index.html marks for translation: data-i18n, data-i18n-html, data-i18n-attr. */
function pageKeys(html) {
  const keys = [];
  // The mark is asked for in the opening tag, so that <html>…</html> is not taken as one element.
  for (const [, , attrs, inner] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\sdata-i18n(?:-html)?(?=[\s=>])[^>]*)>([\s\S]*?)<\/\1>/gi)) {
    if (/\sdata-i18n-html(?=[\s=>]|$)/.test(attrs)) keys.push(collapse(inner));
    else if (/\sdata-i18n(?=[\s=>]|$)/.test(attrs)) keys.push(collapse(decode(inner)));
  }
  // What a borrower reads in place of an element's own text.
  for (const [, text] of html.matchAll(/\sdata-i18n-borrower="([^"]*)"/g)) keys.push(decode(text));
  for (const [tag] of html.matchAll(/<[a-z][^>]*\sdata-i18n-attr="[^"]*"[^>]*>/gi)) {
    for (const name of tag.match(/\sdata-i18n-attr="([^"]*)"/)[1].split(",")) {
      const value = tag.match(new RegExp(`\\s${name.trim()}="([^"]*)"`));
      assert.ok(value, `${tag} has no ${name} to translate`);
      keys.push(decode(value[1]));
    }
  }
  return keys;
}

const LOGIC_KEYS = codeKeys(read("compare.mjs"));
const PAGE_KEYS = [...pageKeys(read("index.html")), ...codeKeys(read("app.js"))];
const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const tags = (text) => [...text.matchAll(/<\/?[a-z][^>]*>/gi)].map((m) => m[0]).sort();

afterEach(() => setLanguage("en"));

test("the code and the page mark texts for translation", () => {
  assert.ok(LOGIC_KEYS.length > 50, `${LOGIC_KEYS.length} texts found in compare.mjs`);
  assert.ok(PAGE_KEYS.length > 100, `${PAGE_KEYS.length} texts found in index.html and app.js`);
});

test("every text has a Chinese translation", () => {
  assert.deepEqual(LOGIC_KEYS.filter((key) => !Object.hasOwn(ZH_LOGIC, key)), [], "compare.mjs texts missing from lang/zh-logic.mjs");
  const zh = TRANSLATIONS.zh;
  assert.deepEqual([...new Set(PAGE_KEYS.filter((key) => !Object.hasOwn(zh, key)))], [], "page texts missing from lang/zh-page.mjs");
});

test("no translation is left over from a text that has gone", () => {
  const used = new Set([...LOGIC_KEYS, ...PAGE_KEYS]);
  assert.deepEqual(Object.keys(ZH_LOGIC).filter((key) => !used.has(key)), []);
  assert.deepEqual(Object.keys(ZH_PAGE).filter((key) => !used.has(key)), []);
});

test("a translation keeps the values and tags of its English, and is not empty", () => {
  for (const [key, zh] of Object.entries(TRANSLATIONS.zh)) {
    assert.equal(typeof zh, "string", key);
    assert.ok(zh.trim(), `empty translation for ${key}`);
    assert.deepEqual(names(zh), names(key), `values of: ${key}`);
    assert.deepEqual(tags(zh), tags(key), `tags of: ${key}`);
  }
});

test("the two dictionaries do not translate one text two ways", () => {
  for (const key of Object.keys(ZH_LOGIC)) {
    if (Object.hasOwn(ZH_PAGE, key)) assert.equal(ZH_PAGE[key], ZH_LOGIC[key], key);
  }
});

test("t gives the English as written, or the translation, with the values put in", () => {
  const key = LOGIC_KEYS.find((k) => /\{\w+\}/.test(k));
  const vars = Object.fromEntries(names(key).map((name) => [name, `<${name}>`]));
  const english = t(key, vars);
  assert.equal(english, key.replace(/\{(\w+)\}/g, (_, name) => `<${name}>`));
  assert.equal(setLanguage("zh"), "zh");
  const chinese = t(key, vars);
  assert.notEqual(chinese, english);
  for (const value of Object.values(vars)) assert.ok(chinese.includes(value), `${value} in ${chinese}`);
  assert.equal(t("a text nobody translated, {n} of them", { n: 3 }), "a text nobody translated, 3 of them");
  assert.equal(t("{missing} stays"), "{missing} stays");
  assert.equal(t("{missing} stays", { other: 1 }), "{missing} stays");
  assert.equal(N_("Client"), "Client");
});

test("a language not on offer means English", () => {
  assert.deepEqual(Object.keys(LANGUAGES), ["en", "zh"]);
  assert.equal(setLanguage("fr"), "en");
  assert.equal(setLanguage("toString"), "en");
  assert.equal(language(), "en");
  assert.equal(locale(), "en-AU");
  setLanguage("zh");
  assert.equal(locale(), "zh-CN");
});

test("the language to start in: the address, then the saved choice, then the browser", () => {
  assert.equal(startLanguage({ search: "?lang=zh", stored: "en", browser: ["en-AU"] }), "zh");
  assert.equal(startLanguage({ search: "?rate=6.3&lang=EN", stored: "zh", browser: ["zh-CN"] }), "en");
  assert.equal(startLanguage({ search: "?lang=fr", stored: "zh", browser: ["en-AU"] }), "zh");
  assert.equal(startLanguage({ search: "", stored: null, browser: ["en-AU", "zh-CN"] }), "zh");
  assert.equal(startLanguage({ search: "", stored: "xx", browser: ["zh-Hant-TW"] }), "zh");
  assert.equal(startLanguage({ search: "", stored: null, browser: ["en-GB", "fr"] }), "en");
  assert.equal(startLanguage(), "en");
});

test("labels kept in tables are translated where they are shown", () => {
  setLanguage("zh");
  for (const field of BOOK_FIELDS) assert.notEqual(t(field.label), field.label, field.label);
  for (const [, label] of REFERENCE_KINDS) assert.match(t(label), /[一-鿿]/, label);
});

test("the sample book is scanned in Chinese, with the same figures as in English", () => {
  const data = JSON.parse(read("data/rates.json"));
  const today = new Date("2026-12-15T00:00:00Z");
  const book = read("sample-book.csv").replace(/\{today([+-]\d+)([dm])\}/g, (_, n, unit) => {
    const d = new Date(today);
    if (unit === "d") d.setUTCDate(d.getUTCDate() + Number(n));
    else d.setUTCMonth(d.getUTCMonth() + Number(n));
    return d.toISOString().slice(0, 10);
  });
  const brands = [...new Set(data.rows.map((row) => row.brand))];
  const scan = () => scanBook(parseCsv(book), data.rows, brands, { today });
  const english = scan();
  setLanguage("zh");
  const chinese = scan();
  assert.equal(chinese.length, english.length);
  assert.ok(chinese.length >= 10);
  chinese.forEach((result, i) => {
    assert.equal(result.status, english[i].status);
    assert.equal(result.annual, english[i].annual);
    if (english[i].note) {
      assert.match(result.note, /[一-鿿]/, `note of row ${i + 1}: ${result.note}`);
      assert.deepEqual(result.note.match(/\d+(?:\.\d+)?/g), english[i].note.match(/\d+(?:\.\d+)?/g), `figures of row ${i + 1}`);
    }
  });
});

test("the view to start in: the address, then the saved choice, then the broker's", () => {
  assert.equal(startAudience({ search: "?lang=zh&for=borrower", stored: "broker" }), "borrower");
  assert.equal(startAudience({ search: "?for=Broker", stored: "borrower" }), "broker");
  assert.equal(startAudience({ search: "?for=banker", stored: "borrower" }), "borrower");
  assert.equal(startAudience({ stored: "nonsense" }), "broker");
  assert.equal(startAudience(), "broker");
});

test("switching replaces the choice in the address, and adds nothing to one without it", () => {
  const site = "https://example.com/rate-review/";
  assert.equal(switchedAddress(`${site}?for=borrower&lang=zh#x`, "for", "broker"), `${site}?for=broker&lang=zh#x`);
  assert.equal(switchedAddress(`${site}?for=borrower&lang=zh`, "lang", "en"), `${site}?for=borrower&lang=en`);
  assert.equal(switchedAddress(site, "for", "broker"), site);
});

test("a text for borrowers is only on an element whose text is translated, and never says client", () => {
  const html = read("index.html");
  const marked = [...html.matchAll(/<[a-z][^>]*\sdata-i18n-borrower="([^"]*)"[^>]*>/g)];
  assert.ok(marked.length >= 5);
  for (const [tag, text] of marked) {
    assert.match(tag, /\sdata-i18n[\s>]/, tag);
    assert.doesNotMatch(text, /client/i);
    assert.doesNotMatch(TRANSLATIONS.zh[decode(text)], /客户/);
  }
});
