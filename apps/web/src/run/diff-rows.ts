/** Two columns out of one list of lines: what was taken out stands beside what came in its place. */
import type { DiffLine } from "@harness/bff/wire";

export interface Pair {
  readonly before: DiffLine | null;
  readonly now: DiffLine | null;
}

/** A gap (`~`) and an equal line are the same on both sides. */
export function pairsOf(lines: readonly DiffLine[]): readonly Pair[] {
  const pairs: Pair[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let at = 0; at < Math.max(removed.length, added.length); at++)
      pairs.push({ before: removed[at] ?? null, now: added[at] ?? null });
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.sign === "-") {
      // Something was put in before this, so a new place begins here.
      if (added.length > 0) flush();
      removed.push(line);
    } else if (line.sign === "+") added.push(line);
    else {
      flush();
      pairs.push({ before: line, now: line });
    }
  }
  flush();
  return pairs;
}
