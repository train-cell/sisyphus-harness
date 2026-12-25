/**
 * Canonical JSON (ADR 0001): keys sorted by code point, no spaces, numbers in ECMAScript form.
 * The same value gives the same bytes in Rust, TypeScript and Python. Digests are taken over these bytes.
 */
import { createHash } from "node:crypto";
import { ContractError } from "./errors.ts";
import { isPlain } from "./kind.ts";

/** The canonical text of a value. Keys whose value is undefined are left out, as JSON does. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return numberText(value);
  if (typeof value === "string") return stringText(value);
  if (Array.isArray(value)) {
    // Array.from visits holes too, so a list with a hole is refused.
    return `[${Array.from(value, (item: unknown) => canonicalJson(item)).join(",")}]`;
  }
  if (isPlain(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(compareCodePoints);
    const pairs = keys.map((key) => `${stringText(key)}:${canonicalJson(value[key])}`);
    return `{${pairs.join(",")}}`;
  }
  throw new ContractError("ERR_SCHEMA_TYPE", "", "a value is not JSON");
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) {
    throw new ContractError("ERR_JSON_NUMBER", "", "NaN and Infinity have no JSON form");
  }
  return String(value);
}

function stringText(value: string): string {
  if (!value.isWellFormed()) {
    throw new ContractError("ERR_JSON_UNICODE", "", "a lone surrogate is not text");
  }
  return JSON.stringify(value);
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
