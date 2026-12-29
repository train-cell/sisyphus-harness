/** Reads how long a provider asks to wait: `retry-after-ms`, or `retry-after` as seconds or as a date (RFC 9110). */
export function retryAfterMs(
  headers: Readonly<Record<string, string>>,
  nowMs: number,
): number | null {
  const byName = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  const exact = number(byName.get("retry-after-ms"));
  if (exact !== null) return Math.ceil(exact);
  const text = byName.get("retry-after");
  const seconds = number(text);
  if (seconds !== null) return Math.ceil(seconds * 1000);
  // Only the form of HTTP. `Date.parse` alone would read "-5" as a day of the year 2001.
  const date = /^[A-Z][a-z]{2,8}, .* GMT$/.test(text ?? "") ? Date.parse(text ?? "") : Number.NaN;
  return Number.isNaN(date) ? null : Math.max(0, date - nowMs);
}

/**
 * `x-should-retry: false`: asking again is of no use, also when a wait stands beside it (developers.openai.com/api/docs/guides/rate-limits and
 * platform.claude.com/docs/en/api/errors, both read on 2026-12-28). The word `true` changes nothing here: it would let a run repeat what it
 * does not repeat by itself.
 */
export const saysFinal = (headers: Readonly<Record<string, string>>): boolean =>
  Object.entries(headers).some(
    ([name, value]) =>
      name.toLowerCase() === "x-should-retry" && value.trim().toLowerCase() === "false",
  );

/** A plain decimal number from zero up, also one that is absurdly large: that is a wait which nobody makes. `Number` alone would also read "", "0x10" and "Infinity". */
function number(text: string | undefined): number | null {
  if (text === undefined || !/^\s*\d+(?:\.\d+)?\s*$/.test(text)) return null;
  return Number(text);
}
