/**
 * Which lines of each version of a file the model was shown in this run. A write that replaces a whole file may go on only when
 * every line of that version was shown: a page that holds a part leaves the rest unseen, and the text written back would lose it.
 */

interface Spans {
  readonly total: number;
  /** Sorted, disjoint and joined where they touch: the lines that were shown, numbered from 1. */
  spans: readonly (readonly [number, number])[];
}

export class ShownLines {
  readonly #versions = new Map<string, Spans>();

  /** Notes that the lines from..to of a version of `total` lines were shown. An empty range still notes the version. */
  add(version: string, total: number, from: number, to: number): void {
    const known = this.#versions.get(version) ?? { total, spans: [] };
    const spans = to < from ? known.spans : joined([...known.spans, [from, to]]);
    this.#versions.set(version, { total, spans });
  }

  /** True when the version is known and every one of its lines was shown. */
  whole(version: string): boolean {
    const known = this.#versions.get(version);
    if (known === undefined) return false;
    const shown = known.spans.reduce((count, [from, to]) => count + (to - from + 1), 0);
    return shown >= known.total;
  }
}

function joined(spans: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  const out: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last !== undefined && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
