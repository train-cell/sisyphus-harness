/** A reading of the computer: the middle one of several looks, and how far they lie apart. */
import type { ContractTypes } from "@harness/protocol";

export type HardwareProfile = ContractTypes["HardwareProfile"];
export type Reading = HardwareProfile["readings"][number];
export type Unit = Reading["unit"];

/** A reading, and why it has no value when it has none. */
export interface Look {
  readonly reading: Reading;
  readonly why: string | null;
}

/** The middle one, or the mean of the two in the middle. One slow look, because something else happened, does not move it. */
export function middle(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length / 2;
  const [low = 0, high = low] = sorted.slice(Math.ceil(half) - 1, Math.floor(half) + 1);
  return (low + high) / 2;
}

const rounded = (value: number): number => Math.round(value * 100) / 100;

export function readingOf(id: string, unit: Unit, looks: readonly number[]): Look {
  if (looks.length === 0) return nothing(id, unit, "nothing could be read");
  const spread = looks.length === 1 ? null : rounded(Math.max(...looks) - Math.min(...looks));
  return { reading: { reading_id: id, value: rounded(middle(looks)), unit, spread }, why: null };
}

/** What could not be read has no value. It is never zero: zero would be a very slow computer. */
export function nothing(id: string, unit: Unit, why: string): Look {
  const sentence = `${why.charAt(0).toUpperCase()}${why.slice(1).replace(/\.$/, "")}.`;
  return { reading: { reading_id: id, value: null, unit, spread: null }, why: sentence };
}
