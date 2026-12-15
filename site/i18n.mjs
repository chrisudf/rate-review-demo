// The page's two languages. English is the text written in the code; Chinese is looked up
// from it in lang/zh-logic.mjs (what compare.mjs says) and lang/zh-page.mjs (the page).
//
//   t("Lowest matching rate: {rate} at {lender}", { rate: "6.19%", lender: "ANZ" })
//
// returns the English with the values put in, or the Chinese sentence for that English when
// the language is "zh". A text with no translation stays English, so nothing breaks when a
// sentence is added and not yet translated; tests/i18n.test.mjs lists what is missing.
import ZH_LOGIC from "./lang/zh-logic.mjs";
import ZH_PAGE from "./lang/zh-page.mjs";

/** The languages on offer, by code, each under its own name. */
export const LANGUAGES = { en: "English", zh: "中文" };

/** Each language's translations from the English text. English has none. */
export const TRANSLATIONS = { zh: { ...ZH_LOGIC, ...ZH_PAGE } };

const LOCALES = { en: "en-AU", zh: "zh-CN" };
const STORAGE_KEY = "rate-review.lang";

let current = "en";

/** The language in use: "en" or "zh". */
export const language = () => current;

/** Change the language. A code that is not on offer means English. Returns the one set. */
export function setLanguage(code) {
  current = Object.hasOwn(LANGUAGES, code) ? code : "en";
  return current;
}

/** The locale for dates and numbers in the language in use ("en-AU" or "zh-CN"). */
export const locale = () => LOCALES[current];

/**
 * The text in the language in use, with each {name} replaced by vars.name. The English
 * text is the key, so write it in full as a literal: the test that finds untranslated text
 * reads the code for t("...") and N_("...").
 */
export function t(text, vars = null) {
  const template = current === "en" ? text : (TRANSLATIONS[current]?.[text] ?? text);
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}

/**
 * Marks a text for translation without translating it: for a table of labels made when the
 * module loads, before the language is known. Pass the label through t() where it is shown.
 */
export const N_ = (text) => text;

/**
 * The language to start in: `?lang=` in the address, else the one chosen before in this
 * browser, else Chinese for a browser set to Chinese and English for any other.
 */
export function startLanguage({ search = "", stored = null, browser = [] } = {}) {
  const asked = new URLSearchParams(search).get("lang");
  for (const code of [asked, stored]) {
    if (code && Object.hasOwn(LANGUAGES, code.toLowerCase())) return code.toLowerCase();
  }
  return browser.some((tag) => /^zh\b/i.test(tag ?? "")) ? "zh" : "en";
}

/** Read and keep the choice in the browser. Both do nothing where storage is not allowed. */
export function storedLanguage() {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function storeLanguage(code) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, code);
  } catch {
    // Private browsing: the choice lasts until the page is closed.
  }
}
