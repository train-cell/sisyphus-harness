/** The numbers of §15 made from the spans of a real run (plan §15, `/metrics`). */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { metricsOf } from "../../../runtime/src/trace/metrics.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

it("a run with one tool call gives its turns, its times to the first piece, and null for what is not measured", async () => {
  await shop.scene([writes("ζ.txt", "επτά\n"), says(text("Έγινε."))]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", "Γράψε το ζ.txt"])).exit).toBe(3);

  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const spans = (await shop.at.system.call("ledger.query_trace", {
    trace_id: runs[0]?.run_id ?? "",
  })) as { name: string; attributes: Record<string, unknown> }[];
  const numbers = metricsOf(spans);

  expect(numbers.harness_turns_total).toBe(2);
  expect(numbers.harness_llm_ttft_seconds.count).toBe(2);
  expect(numbers.harness_llm_ttft_seconds.sum).toBeGreaterThanOrEqual(0);
  // Nothing measures the tokenizer or compaction yet: the numbers say so instead of zero.
  expect(numbers.harness_tokenizer_mape_ratio).toBeNull();
  expect(numbers.harness_compaction_recall_ratio).toBeNull();
});
