/**
 * Canonical JSON (ADR 0001): keys sorted by code point, no spaces, numbers in ECMAScript form.
 * The same value gives the same bytes in Rust, TypeScript and Python. Digests are taken over these bytes.
 */
import { createHash } from "node:crypto";
import { ContractError } from "./errors.ts";

/** The canonical text of a value. Keys whose value is undefined are left out, as JSON does. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ContractError("ERR_JSON_NUMBER", "", "NaN and Infinity have no JSON form");
    }
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(compareCodePoints);
    const pairs = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${pairs.join(",")}}`;
  }
  throw new ContractError("ERR_SCHEMA_TYPE", "", "a value is not JSON");
}

/** The SHA-256 of the canonical text, as 64 lowercase hexadecimal digits. */
export function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/** Orders two strings by code point, which is the order of the UTF-8 bytes. */
export function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, (char) => char.codePointAt(0) ?? 0);
  const b = Array.from(right, (char) => char.codePointAt(0) ?? 0);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}
