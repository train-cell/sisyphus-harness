/** Where the lines of an old text stand in a new one, so that a problem that was there before is known again after an edit. */
import { linesOf } from "../files/text-file.ts";

/** Lines of the new text, counted from 1, both included. `isSame` when it is one line and nobody has changed it. */
export interface Lines {
  readonly first: number;
  readonly last: number;
  readonly isSame: boolean;
}

/**
 * For a line of the old text, counted from 1, where it is in the new one. A line that was changed can be any of those between its
 * neighbours. There is none of them when it is gone.
 */
export type LineMap = (line: number) => Lines;

export function lineMap(before: string, after: string): LineMap {
  const old = linesOf(before);
  const now = linesOf(after);
  const places = new Map<number, number>();
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) {
    places.set(start, start);
    start += 1;
  }
  let end = 0;
  const most = Math.min(old.length, now.length) - start;
  while (end < most && old[old.length - 1 - end] === now[now.length - 1 - end]) {
    end += 1;
    places.set(old.length - end, now.length - end);
  }
  const pairs = inOrder(onlyOnce(old, now, start, end));
  const taken = new Set(places.values());
  for (const pair of pairs) spread(old, now, places, taken, pair);
  const above: number[] = [];
  const below: number[] = [];
  for (let at = 0, last = -1; at < old.length; at += 1) above[at] = last = places.get(at) ?? last;
  for (let at = old.length - 1, next = now.length; at >= 0; at -= 1) {
    below[at] = next = places.get(at) ?? next;
  }
  return (line) => {
    const place = places.get(line - 1);
    if (place !== undefined) return { first: place + 1, last: place + 1, isSame: true };
    const [first, last] = [(above[line - 1] ?? now.length) + 2, below[line - 1] ?? now.length];
    return { first, last, isSame: false };
  };
}

type Pair = readonly [number, number];

/** Lines that stand once in each text between the equal ends. They belong together without a doubt. */
function onlyOnce(
  old: readonly string[],
  now: readonly string[],
  start: number,
  end: number,
): Pair[] {
  const once = (lines: readonly string[]) => {
    const seen = new Map<string, number | null>();
    for (let at = start; at < lines.length - end; at += 1) {
      const line = lines[at] ?? "";
      seen.set(line, seen.has(line) ? null : at);
    }
    return seen;
  };
  const there = once(now);
  const pairs: Pair[] = [];
  for (const [line, from] of once(old)) {
    const to = there.get(line);
    if (from !== null && to !== null && to !== undefined) pairs.push([from, to]);
  }
  return pairs.sort((a, b) => a[0] - b[0]);
}

/** The longest row of pairs in which both numbers go up. A line that was moved past others drops out. */
function inOrder(pairs: readonly Pair[]): Pair[] {
  const ends: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, to], index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((pairs[ends[middle] ?? 0]?.[1] ?? 0) < to) low = middle + 1;
      else high = middle;
    }
    previous[index] = ends[low - 1] ?? -1;
    ends[low] = index;
  });
  const row: Pair[] = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = previous[at] ?? -1) {
    const pair = pairs[at];
    if (pair !== undefined) row.unshift(pair);
  }
  return row;
}

/** The equal lines around a sure pair belong together too. */
function spread(
  old: readonly string[],
  now: readonly string[],
  places: Map<number, number>,
  taken: Set<number>,
  [from, to]: Pair,
): void {
  for (const step of [1, -1]) {
    for (let at = step === 1 ? 0 : -1; ; at += step) {
      const [a, b] = [from + at, to + at];
      if (old[a] === undefined || old[a] !== now[b] || places.has(a) || taken.has(b)) break;
      places.set(a, b);
      taken.add(b);
    }
  }
}
