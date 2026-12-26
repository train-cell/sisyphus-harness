/**
 * The code that the window of the desktop app puts into the address (`#code=…`). The page takes it out of the address before it asks the
 * server anything, so the address keeps no trace of it. A fragment is not sent to the server, and not as a referrer either.
 */
const KEY = "code";
let isWindow = false;

/** Whether this page stands in the window of the desktop app, where nobody has a terminal beside it. Only that window opens it so. */
export const isInWindow = (): boolean => isWindow;

/** The code from the address, or null when the address has none. An address with a code loses it here, once. */
export function takeCodeFromAddress(): string | null {
  const code = new URLSearchParams(location.hash.slice(1)).get(KEY);
  if (code === null) return null;
  isWindow = true;
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  const typed = code.trim();
  return typed === "" ? null : typed;
}
