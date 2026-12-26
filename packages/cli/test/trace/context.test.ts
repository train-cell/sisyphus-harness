/** The spans of the context (plan §15): the count of each request, its slots, and a compaction, as the real program writes them. */
import { writeFileSync } from "node:fs";
import { SessionMessages } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { metricsOf, type SpanRow } from "../../../runtime/src/trace/metrics.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { bash, Workshop } from "../support/workshop.ts";

interface Span extends SpanRow {
  readonly span_id: string;
  readonly parent_span_id: string | null;
}

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));
/** A provider that says how many tokens the prompt had: the count of the request is measured against it. */
/** The provider's own count of the last request: the count of the request is measured against it. */
const usage = { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 20 } as const;
const FLAG = "context.background_compaction";
const TYPED = "Στάσου: μόνο το «a.txt» 🐑, και τίποτε άλλο!";

async function spansOfLastRun(): Promise<Span[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const trace_id = runs[0]?.run_id ?? "";
  return (await shop.at.system.call("ledger.query_trace", { trace_id })) as Span[];
}

it("each request has one count and one context span under its own turn, and they agree", async () => {
  // The project of the run is made by `scene`, so the file goes there after it.
  await shop.scene([read("a.txt", "c1"), says(text("Έγινε."))]);
  writeFileSync(shop.inProject("a.txt"), "ένα\n");
  expect((await shop.cli(["run", "Διάβασε το a.txt"])).exit).toBe(0);

  const spans = await spansOfLastRun();
  const turns = spans.filter((span) => span.name === "harness.turn").map((span) => span.span_id);
  const counts = spans.filter((span) => span.name === "harness.tokenizer.count");
  const contexts = spans.filter((span) => span.name === "harness.context.append");
  expect(counts.map((span) => span.parent_span_id)).toEqual(turns);
  expect(contexts.map((span) => span.parent_span_id)).toEqual(turns);
  // No tokenizer of this model is in the test, so the count is an estimate, and it says so.
  for (const span of counts) {
    expect(span.attributes.method).toBe("estimated");
    expect(span.attributes.predicted_tokens).toEqual(expect.any(Number));
  }
  // The count and the context of one request are the same number: the slots add up to what was counted.
  expect(contexts.map((span) => span.attributes.total_tokens)).toEqual(
    counts.map((span) => span.attributes.predicted_tokens),
  );
});

/**
 * The run of the beside test (copied, since it is a test of its own): two long files, a question and a message while it is open. The
 * window is filled up by then, so the run begins a compaction by itself, beside the conversation.
 */
it("a compaction that the run begins by itself writes one span from its result, and the ratios come from the spans", async () => {
  expect((await shop.cli(["flags", "set", FLAG, "on"])).exit).toBe(0);
  const server = await shop.scene([
    read("μεγάλο1.txt", "c1"),
    read("μεγάλο2.txt", "c2"),
    bash("touch x", "c3"),
    { ...says(text("Εντάξει, μόνο το a.txt.")), usage },
  ]);
  for (const name of [1, 2]) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(`μεγάλο${name}.txt`), `${lines.join("\n")}\n`);
  }
  shop.models({
    default: "replay/replay-model",
    providers: [
      {
        id: "replay",
        dialect: "openai",
        base_url: `${server.url}/v1`,
        models: [{ id: "replay-model", context_window: 17_000, max_output_tokens: 1_024 }],
      },
    ],
  });
  const going = shop.cli(["run", "Διάβασε τα αρχεία", "--wait-minutes", "5", "--json"]);
  const code = await shop.questionCode();
  const { runs } = (await shop.cli(["history", "--json"])).json() as {
    runs: { run_id: string }[];
  };
  const run = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
  await new SessionMessages(shop.at.system, run.session_id).steer(run.run_id, TYPED);
  await shop.cli(["deny", code]);
  const done = await going;
  expect(done.exit, done.err).toBe(0);
  // The program says in its story that the conversation was shortened: the span is the record of that.
  expect(done.err).toContain("the conversation was shortened");

  const spans = await spansOfLastRun();
  const turns = spans.filter((span) => span.name === "harness.turn").map((span) => span.span_id);
  const compactions = spans.filter((span) => span.name === "harness.compaction");
  expect(compactions).toHaveLength(1);
  const [compaction] = compactions;
  expect(turns).toContain(compaction?.parent_span_id);
  // The run began it by itself, beside the conversation, when the window filled up.
  expect(compaction?.attributes.trigger).toBe("background");
  expect(compaction?.attributes.trigger_ratio).toEqual(expect.any(Number));
  expect(typeof compaction?.attributes.recall_verified).toBe("boolean");
  // The ratios are numbers now: one tokenizer error for the request with a provider count, and one recall per compaction.
  const ratios = metricsOf(spans);
  expect(ratios.harness_tokenizer_mape_ratio).toEqual(expect.any(Number));
  expect(ratios.harness_compaction_recall_ratio).toEqual(expect.any(Number));
});
