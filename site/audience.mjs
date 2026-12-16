// Who the page is being read by: a broker, who gets everything, or a borrower with one loan
// of their own, who gets the one-loan check in words meant for them. Both use the same data
// and the same sums; this only decides what is shown. It is a view, not a permission.
export const AUDIENCES = ["borrower", "broker"];

const STORAGE_KEY = "rate-review.audience";

/**
 * The view to start in: `?for=borrower` or `?for=broker` in the address, else the one chosen
 * before in this browser, else the broker's, which shows the whole tool.
 */
export function startAudience({ search = "", stored = null } = {}) {
  const asked = new URLSearchParams(search).get("for")?.toLowerCase();
  return [asked, stored].find((name) => AUDIENCES.includes(name)) ?? "broker";
}

/** The address with `name` set to `value`, if it has that parameter; otherwise as it was. */
export function switchedAddress(href, name, value) {
  const url = new URL(href);
  if (!url.searchParams.has(name)) return href;
  url.searchParams.set(name, value);
  return url.href;
}

/** Read and keep the choice in the browser. Both do nothing where storage is not allowed. */
export function storedAudience() {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function storeAudience(name) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, name);
  } catch {
    // Private browsing: the choice lasts until the page is closed.
  }
}
