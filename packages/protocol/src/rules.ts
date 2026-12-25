/** Small rules that the generated zod schemas and the validator share: time, length, equality and nulls. */
import { z } from "zod";
import { canonicalJson } from "./canonical.ts";
import { isPlain } from "./kind.ts";

/** The largest integer that a double holds exactly (ADR 0001). */
export const SAFE_MAX = Number.MAX_SAFE_INTEGER;

const DATE_TIME =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]{1,9})?Z$/;

/** The length of a text in code points, which is how the schemas count text. */
export function codePointLength(text: string): number {
  return [...text].length;
}

/** UTC only: YYYY-MM-DDTHH:MM:SS, an optional fraction of 1 to 9 digits, then Z. The date must exist. */
export function isDateTime(text: string): boolean {
  const match = DATE_TIME.exec(text);
  if (match === null) return false;
  const [year, month, day, hour, minute, second] = [1, 2, 3, 4, 5, 6].map((group) =>
    Number(match[group]),
  );
  if (year === undefined || month === undefined || day === undefined) return false;
  if (hour === undefined || minute === undefined || second === undefined) return false;
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}

/** The number of days in a month. February counts the leap years of the Gregorian calendar. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !isArray(value);
}

/** Equality of two JSON values as the schemas read it: numbers by value, booleans only with booleans. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (typeof left !== typeof right) return false;
  if (isArray(left) && isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]))
    );
  }
  return left === right;
}

/**
 * The place of the first item that is equal to an earlier one, or null. Two JSON values are equal exactly
 * when their canonical texts are, so a set of texts finds a repetition in one pass over a long list.
 */
export function firstRepeated(items: readonly unknown[]): number | null {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const text = typeof item === "string" ? JSON.stringify(item) : canonicalJson(item);
    if (seen.has(text)) return index;
    seen.add(text);
  }
  return null;
}

/** True when no two items are equal (deep comparison). Used as a zod refinement. */
export function uniqueItems(items: readonly unknown[]): boolean {
  return firstRepeated(items) === null;
}

/** Any JSON value. A missing key is refused, so the field is required; null is a value. */
export const anyJson = z
  .unknown()
  .refine((value) => value !== undefined, { message: "is required" });

/**
 * A free object: any keys, any JSON values. Arrays, texts and null are refused.
 * z.record would copy the object and drop a key named __proto__ on the way.
 */
export const anyObject = z.custom<Record<string, unknown>>(isPlain, {
  message: "an object is expected",
});
