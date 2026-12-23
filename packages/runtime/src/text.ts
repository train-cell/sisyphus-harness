/** Text that everybody takes. Half a letter (one part of a surrogate pair) is no text: the kernel and the providers refuse it. */

/** The same value, with every broken letter in its texts and its keys replaced by the sign for one. */
export function withWholeLetters<T>(value: T): T {
  return whole(value) as T;
}

function whole(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map(whole);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key.toWellFormed(), whole(item)]),
  );
}
