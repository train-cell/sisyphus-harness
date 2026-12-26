/**
 * The proof by hand (plan §15): one real run with a tool, a failed call and the repair of it, read back from the record as a tree.
 * The model asks for a file that is not there, gets the error, and asks for the right one.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";

interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly start_ns: number;
  readonly end_ns: number;
  readonly status: string;
  readonly attributes: Record<string, unknown>;
}

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());
afterAll(closeReplays);

const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));

it("a run with a failed tool call and its repair reads back as one tree, each child inside its turn", async () => {
  await shop.scene([read("nope.txt", "c1"), read("a.txt", "c2"), says(text("Το a.txt λέει ένα."))]);
  const done = await shop.cli(["run", "Διάβασε το a.txt"]);
  expect(done.exit, done.err).toBe(0);

  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const spans = (await shop.at.system.call("ledger.query_trace", {
    trace_id: runs[0]?.run_id ?? "",
  })) as Span[];
  const ids = new Set(spans.map((span) => span.span_id));
  const turns = spans
    .filter((span) => span.name === "harness.turn")
    .sort((a, b) => Number(a.attributes.turn_index) - Number(b.attributes.turn_index));
  expect(turns).toHaveLength(3);

  // Every parent is a span of the same trace, and no span is written twice.
  expect(new Set(spans.map((span) => span.span_id)).size).toBe(spans.length);
  for (const span of spans) {
    if (span.parent_span_id !== null) expect(ids.has(span.parent_span_id)).toBe(true);
  }

  // Each child lies inside the time of its turn, so that the sum of the children fits in the parent.
  for (const turn of turns) {
    const children = spans.filter((span) => span.parent_span_id === turn.span_id);
    expect(children.length).toBeGreaterThan(0);
    for (const child of children) {
      expect(child.start_ns).toBeGreaterThanOrEqual(turn.start_ns);
      expect(child.end_ns).toBeLessThanOrEqual(turn.end_ns);
    }
  }

  // The failed call is an error, and its repair is the call after it, under the next turn.
  const tools = spans
    .filter((span) => span.name === "harness.tool.exec")
    .sort((a, b) => a.start_ns - b.start_ns);
  expect(tools.map((span) => span.status)).toEqual(["ERROR", "OK"]);
  expect(tools.map((span) => span.parent_span_id)).toEqual([turns[0]?.span_id, turns[1]?.span_id]);
});
