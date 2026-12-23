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
  const date = text === undefined ? Number.NaN : Date.parse(text);
  return Number.isNaN(date) ? null : Math.max(0, date - nowMs);
}

/** A plain decimal number from zero up. `Number` alone would also read "", "0x10" and "Infinity". */
function number(text: string | undefined): number | null {
  if (text === undefined || !/^\s*\d{1,12}(?:\.\d{1,6})?\s*$/.test(text)) return null;
  return Number(text);
}
