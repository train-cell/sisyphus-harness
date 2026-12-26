/** The number of spans of a long run is bounded and known (plan §15, "Limits"). */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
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
  readonly name: string;
  readonly attributes: Record<string, unknown>;
}

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

it("a run of 200 turns with a tool call in each of 199 of them writes 999 spans, and counts every one it does not store", async () => {
  // The default cap is 200 turns: 199 turns that read a file, and the last one that answers. Reads ask nobody, so the run never waits.
  const turns: unknown[] = [];
  for (let number = 1; number <= 199; number += 1) {
    turns.push(calls(call(`c${number}`, "read"), args({ path: `n${number}.txt` })));
  }
  turns.push(says(text("Έγινε.")));
  await shop.scene(turns);
  for (let number = 1; number <= 199; number += 1) {
    writeFileSync(shop.inProject(`n${number}.txt`), `${number}\n`);
  }
  // The cap of a balanced run is 60 turns, and a run that reaches it asks the person; this run is allowed 250.
  const done = await shop.cli([
    "run",
    "--max-turns",
    "250",
    "--max-tokens",
    "100000000",
    "Διάβασε 199 αρχεία",
  ]);
  expect(done.exit, done.err).toBe(0);

  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const spans = (await shop.at.system.call("ledger.query_trace", {
    trace_id: runs[0]?.run_id ?? "",
  })) as Span[];
  const count = (name: string) => spans.filter((span) => span.name === name).length;

  // Per turn: one turn span and one span per model attempt (this run had one attempt each), and one per tool call.
  expect(count("harness.turn")).toBe(200);
  expect(count("harness.llm.call")).toBe(200);
  expect(count("harness.tool.exec")).toBe(199);
  // Each request is counted once and its slots are written once: 200 + 200 + 199 + 200 + 200 = 999.
  expect(count("harness.tokenizer.count")).toBe(200);
  expect(count("harness.context.append")).toBe(200);
  // Nothing goes missing without a count: the spans stored plus the lost ones are the 999 that were written. On a busy
  // computer the last few writes can miss the setting of the end of the run; then the count stands in the last turn.
  const [last] = spans.filter((span) => span.name === "harness.turn").slice(-1);
  const lost = last?.attributes.lost_spans;
  expect(typeof lost).toBe("number");
  expect(spans.length + (lost as number)).toBe(999);
}, 170_000);
