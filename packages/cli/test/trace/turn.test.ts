/** The trace of a turn (plan §15): a real run of the real program, read back from the real kernel. */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop, writes } from "../support/workshop.ts";

interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly attributes: Record<string, unknown>;
}

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The spans that the kernel stored for the last run, in their order. */
async function spansOfLastRun(): Promise<Span[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const trace_id = runs[0]?.run_id ?? "";
  return (await shop.at.system.call("ledger.query_trace", { trace_id })) as Span[];
}

it("a run with one tool call writes one parentless harness.turn per model request", async () => {
  await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγραψα το β.txt."))]);
  const done = await shop.cli(["run", "Γράψε το β.txt"]);
  expect(done.exit).toBe(0);

  const turns = (await spansOfLastRun()).filter((span) => span.name === "harness.turn");
  // The numbers are those of the record: the first request is turn 1, as its status event says.
  expect(turns.map((span) => span.attributes.turn_index)).toEqual([1, 2]);
  expect(turns.every((span) => span.parent_span_id === null)).toBe(true);
});
