/** The layout of the waterfall, without a browser: where each span stands in time and under which step, and what a gap is (plan §15). */
import { expect, test } from "@playwright/test";
import { layoutOf, msOf, type Span } from "../src/studio/history/spans.ts";

const span = (
  span_id: string,
  parent_span_id: string | null,
  start_ns: number,
  end_ns: number,
  status = "OK",
): Span => ({ span_id, parent_span_id, name: span_id, start_ns, end_ns, status, attributes: {} });

test("each span stands in time from the first start, and under its own step", () => {
  const layout = layoutOf([
    span("b", "a", 2_000_000, 5_000_000),
    span("a", null, 1_000_000, 9_000_000),
    span("c", "b", 3_000_000, 4_000_000),
  ]);
  expect(layout.rows.map((row) => [row.span.span_id, row.depth, row.from, row.to])).toEqual([
    ["a", 0, 0, 8_000_000],
    ["b", 1, 1_000_000, 4_000_000],
    ["c", 2, 2_000_000, 3_000_000],
  ]);
  expect([layout.total, layout.deepest, layout.gaps]).toEqual([8_000_000, 2, 0]);
});

test("a span whose step was not kept is a gap, and is not shown as a first step", () => {
  const layout = layoutOf([span("x", "missing", 0, 10), span("y", null, 0, 20)]);
  expect(layout.rows.filter((row) => row.isGap).map((row) => row.span.span_id)).toEqual(["x"]);
  expect(layout.gaps).toBe(1);
});

test("parents that point at each other end the layout, and nothing is lost", () => {
  const layout = layoutOf([span("p", "q", 0, 10), span("q", "p", 5, 15)]);
  expect(layout.rows).toHaveLength(2);
});

test("a span that ends before it starts is drawn at its start, not backwards", () => {
  const [row] = layoutOf([span("z", null, 100, 50)]).rows;
  expect([row?.from, row?.to]).toEqual([0, 0]);
});

test("no span has nothing to place, and no duration is shown as a value that was not measured", () => {
  expect(layoutOf([])).toEqual({ rows: [], total: 0, gaps: 0, deepest: 0, slots: 0 });
  expect(msOf(1_500_000)).toBe("1.5");
  expect(msOf(250_000_000)).toBe("250.0");
  expect(msOf(2_500_000_000)).toBe("2500");
});

test("a thousand spans are laid out in a few milliseconds", () => {
  const spans = Array.from({ length: 1000 }, (_, at) =>
    span(`s${at}`, at === 0 ? null : "s0", at * 1000, at * 1000 + 700),
  );
  const started = performance.now();
  const layout = layoutOf(spans);
  const took = performance.now() - started;
  expect(layout.rows).toHaveLength(1000);
  // The number is what the page can afford; a slow machine gets a wide margin, and the number is reported as it is.
  console.log(`layout of 1000 spans took ${took.toFixed(2)} ms`);
  expect(took).toBeLessThan(500);
});

test("spans that overlap at the same depth are drawn in lanes of their own, and a child goes below every lane of its depth", () => {
  // A and B are both at the top and overlap; C starts after A has ended, so it takes A's lane again. D is a child of A.
  const layout = layoutOf([
    span("A", null, 0, 10),
    span("B", null, 2, 8),
    span("C", null, 11, 12),
    span("D", "A", 3, 4),
  ]);
  const lanes = Object.fromEntries(
    layout.rows.map((row) => [row.span.span_id, [row.lane, row.slot]]),
  );
  expect(lanes).toEqual({
    A: [0, 0],
    B: [1, 1],
    C: [0, 0],
    D: [0, 2],
  });
  expect(layout.slots).toBe(3);
});
