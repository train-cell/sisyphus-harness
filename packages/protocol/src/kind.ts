/** What a JavaScript value is in JSON (ADR 0001, "Values that JSON cannot hold"). */
export type JsonKind = "null" | "boolean" | "number" | "string" | "array" | "object";

/**
 * The JSON kind of a value, or null when JSON cannot hold it: NaN, Infinity, undefined, functions, big
 * integers, and class instances such as Date and Map. JSON.stringify drops or changes those silently.
 */
export function kindOf(value: unknown): JsonKind | null {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isFinite(value) ? "number" : null;
  if (typeof value === "string") return "string";
  if (Array.isArray(value)) return "array";
  return isPlain(value) ? "object" : null;
}

/** An object literal, or one without a prototype. The prototype of another realm counts as well. */
export function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** False when the text, or a key of the object, holds half a surrogate pair. Such text has no UTF-8 form. */
export function isWellFormed(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed();
  return !isPlain(value) || Object.keys(value).every((key) => key.isWellFormed());
}
