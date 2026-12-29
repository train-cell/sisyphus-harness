/** Names that are close to a wrong one, for the answer to a call of a tool that does not exist. */

const MAX_NEAR = 3;

/** The known names that are most like this one, the closest first. Nothing when none is like it: `most` of its letters may be wrong. */
export function nearest(wrong: string, known: readonly string[], most = 0.5): string[] {
  const wanted = plain(wrong);
  if (wanted === "") return [];
  return known
    .map((name) => ({ name, far: distance(wanted, plain(name)) }))
    .filter(({ far }) => far <= most)
    .sort((a, b) => a.far - b.far || (a.name < b.name ? -1 : 1))
    .slice(0, MAX_NEAR)
    .map(({ name }) => name);
}

/** The end of a sentence about an unknown name. */
export function didYouMean(wrong: string, known: readonly string[]): string {
  const near = nearest(wrong, known);
  return near.length === 0 ? "" : ` Did you mean ${near.join(", ")}?`;
}

const plain = (name: string): string =>
  [...name.toLowerCase()]
    .filter((letter) => /[\p{L}\p{N}]/u.test(letter))
    .slice(0, 64)
    .join("");

/** 0 for the same name, 1 for nothing in common. A name inside the other one is close. */
function distance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length > 2 && right.length > 2 && (left.includes(right) || right.includes(left)))
    return 0.2;
  return edits(left, right) / Math.max(left.length, right.length, 1);
}

/** How many letters must be added, taken away or changed. */
function edits(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const change = (row[j - 1] ?? 0) + (left[i - 1] === right[j - 1] ? 0 : 1);
      next.push(Math.min(change, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1));
    }
    row = next;
  }
  return row.at(-1) ?? 0;
}
