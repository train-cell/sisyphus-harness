/**
 * Which lines of each version of a file the model was shown in this run. A write that replaces a whole file is held back when only a part of
 * that version was shown: the text written back would lose the rest. A version of which this run has shown nothing holds nothing back: whoever
 * has its digest knows it from before, for example from the part of the conversation in front of a `resume`.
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

  /** True when some of the version was shown, and not every line of it. */
  partly(version: string): boolean {
    return this.#versions.has(version) && !this.whole(version);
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
