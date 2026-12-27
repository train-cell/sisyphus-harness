/**
 * What a person has just answered leaves its list, because it waits no longer. How that went has to stay beside it until the person leaves the
 * page, so the page keeps it in its place.
 */
import { useState } from "react";

interface Kept<T> {
  readonly one: T;
  /** Whether the server still has it in the list. */
  readonly isHere: boolean;
}

export function useKept<T>(items: readonly T[], keyOf: (one: T) => string) {
  const [kept, setKept] = useState<readonly T[]>([]);
  const isIn = (all: readonly T[], one: T) => all.some((other) => keyOf(other) === keyOf(one));
  const all: readonly Kept<T>[] = [
    ...kept.filter((one) => !isIn(items, one)).map((one) => ({ one, isHere: false })),
    ...items.map((one) => ({ one, isHere: true })),
  ];
  // As it stands now: what was kept of an earlier question is over.
  const keep = (one: T) =>
    setKept((before) =>
      isIn(before, one)
        ? before.map((other) => (keyOf(other) === keyOf(one) ? one : other))
        : [...before, one],
    );
  return { all, keep };
}
