/**
 * The layout of the waterfall (plan §15): where each span of a run stands in time and in depth. Times come from the kernel in
 * nanoseconds; the layout counts them from the start of the run. Touches neither `window` nor `import.meta`: it is tested without a browser.
 */

export interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly start_ns: number;
  readonly end_ns: number;
  readonly status: string;
  readonly attributes: unknown;
}

export interface Row {
  readonly span: Span;
  /** How many spans lie above this one, through the parents that are there. */
  readonly depth: number;
  /** Start and end, in nanoseconds from the start of the run. */
  readonly from: number;
  readonly to: number;
  /** True when the span names a parent that is not in the list: the parent was not kept. */
  readonly isGap: boolean;
  /** Which lane of its depth the span is drawn in: a span that overlaps another at the same depth takes a lane of its own. */
  readonly lane: number;
  /** The row of the picture, counted over every lane of the depths above: the place of the span from the top. */
  readonly slot: number;
}

export interface Layout {
  readonly rows: readonly Row[];
  /** The length of the whole run in nanoseconds, from its first start to its last end. */
  readonly total: number;
  readonly gaps: number;
  readonly deepest: number;
  /** How many rows of the picture there are: every lane of every depth. */
  readonly slots: number;
}

/** Spans in the order they start, each with its depth and the gaps among them. */
export function layoutOf(spans: readonly Span[]): Layout {
  if (spans.length === 0) return { rows: [], total: 0, gaps: 0, deepest: 0, slots: 0 };
  const origin = Math.min(...spans.map((span) => span.start_ns));
  const byId = new Map(spans.map((span) => [span.span_id, span] as const));
  const depthOf = new Map<string, number>();
  const depth = (span: Span, seen: ReadonlySet<string> = new Set()): number => {
    const known = depthOf.get(span.span_id);
    if (known !== undefined) return known;
    const parent = span.parent_span_id === null ? undefined : byId.get(span.parent_span_id);
    // A parent that cycles back into itself is taken as a root, so that a broken record cannot hang the page.
    const value =
      parent === undefined || seen.has(span.span_id)
        ? 0
        : depth(parent, new Set([...seen, span.span_id])) + 1;
    depthOf.set(span.span_id, value);
    return value;
  };
  const rows = [...spans]
    .sort((a, b) => a.start_ns - b.start_ns || a.span_id.localeCompare(b.span_id))
    .map((span) => ({
      span,
      depth: depth(span),
      from: span.start_ns - origin,
      to: Math.max(span.end_ns, span.start_ns) - origin,
      isGap: span.parent_span_id !== null && !byId.has(span.parent_span_id),
    }));
  const last = Math.max(...rows.map((row) => row.to));
  const deepest = Math.max(...rows.map((row) => row.depth));
  // The lanes of one depth: each one holds the spans that do not overlap in it, the first lane that is free when a span starts.
  const ends = new Map<number, number[]>();
  const lanes = rows.map((row) => {
    const lanesAt = ends.get(row.depth) ?? [];
    let lane = lanesAt.findIndex((end) => end <= row.from);
    if (lane === -1) lane = lanesAt.push(row.to) - 1;
    else lanesAt[lane] = row.to;
    ends.set(row.depth, lanesAt);
    return lane;
  });
  // Each depth starts below every lane of the depths above it.
  const above = new Map<number, number>();
  let slots = 0;
  for (let at = 0; at <= deepest; at++) {
    above.set(at, slots);
    slots += ends.get(at)?.length ?? 0;
  }
  return {
    rows: rows.map((row, index) => ({
      ...row,
      lane: lanes[index] ?? 0,
      slot: (above.get(row.depth) ?? 0) + (lanes[index] ?? 0),
    })),
    total: last,
    gaps: rows.filter((row) => row.isGap).length,
    deepest,
    slots,
  };
}

/** A duration in milliseconds with the decimals that a person can read. Nothing that was not measured is shown as 0. */
export function msOf(nanoseconds: number): string {
  const ms = nanoseconds / 1_000_000;
  return ms >= 1000 ? ms.toFixed(0) : ms.toFixed(1);
}
