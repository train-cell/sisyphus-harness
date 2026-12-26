/** The spans of the context (plan §15): the count of each request, its slots, and a compaction, as the real program writes them. */
import { mkdirSync, writeFileSync } from "node:fs";
import { SessionMessages } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { metricsOf } from "../../../runtime/src/trace/metrics.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));
/** The provider's own count of the last request: the count of the request is measured against it. */
const usage = { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 20 } as const;
const FLAG = "context.background_compaction";
const TYPED = "Στάσου: μόνο το «a.txt» 🐑, και τίποτε άλλο!";

const spansOfLastRun = () => lastSpans(shop);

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
  // No tokenizer of this model is in the test, so the count is made from the letters, with the margin that was measured for them.
  for (const span of counts) {
    expect(span.attributes.method).toBe("calibrated");
    expect(span.attributes.predicted_tokens).toEqual(expect.any(Number));
  }
  // The count and the context of one request are the same number: the slots add up to what was counted.
  expect(contexts.map((span) => span.attributes.total_tokens)).toEqual(
    counts.map((span) => span.attributes.predicted_tokens),
  );
});

it("a request says what came since the one before it, what the skills take, and whether its beginning is another one", async () => {
  const skill = (name: string) => {
    const folder = shop.inProject(`.agents/skills/${name}`);
    mkdirSync(folder, { recursive: true });
    const head = `---\nname: ${name}\ndescription: Use it to release a version of ${name}.\n---\n`;
    writeFileSync(`${folder}/SKILL.md`, `${head}Do it.\n`);
  };
  const contexts = async () =>
    (await spansOfLastRun())
      .filter(({ name }) => name === "harness.context.append")
      .map(({ attributes }) => attributes);

  await shop.scene([read("a.txt", "c1"), says(text("Έγινε."))]);
  writeFileSync(shop.inProject("a.txt"), "ένα\n");
  expect((await shop.cli(["run", "Διάβασε το a.txt"])).exit).toBe(0);
  const [first, second] = await contexts();
  // Nobody has sent anything of this conversation before, so all of it is new, and there is no beginning to compare with.
  expect(first).toMatchObject({ prefix_changed: null, skill_catalog_tokens: 0 });
  expect(first?.appended_tokens).toBe(first?.history_tokens);
  expect(first?.prefix_sha256).toMatch(/^[0-9a-f]{64}$/);
  // The call and its result are new in the second one, and nothing else is.
  expect(second).toMatchObject({ prefix_changed: false, prefix_sha256: first?.prefix_sha256 });
  expect(second?.appended_tokens).toBe(
    Number(second?.history_tokens) - Number(first?.history_tokens),
  );
  expect(second?.appended_tokens).toBeGreaterThan(0);

  // The conversation goes on, and its beginning is the same one.
  await shop.modelSays([says(text("Τίποτε άλλο."))]);
  expect((await shop.cli(["run", "Κάτι άλλο;", "--continue"])).exit).toBe(0);
  const [same] = await contexts();
  expect(same).toMatchObject({ prefix_changed: false, prefix_sha256: first?.prefix_sha256 });

  // A new skill stands in the list of the prompt, so the provider reads all of it again.
  skill("release");
  await shop.modelSays([says(text("Και τώρα τίποτε."))]);
  expect((await shop.cli(["run", "Και τώρα;", "--continue"])).exit).toBe(0);
  const [other] = await contexts();
  expect(other?.prefix_changed).toBe(true);
  expect(other?.prefix_sha256).not.toBe(first?.prefix_sha256);
  expect(other?.skill_catalog_tokens).toBeGreaterThan(5);
  expect(other?.skill_catalog_tokens).toBeLessThan(Number(other?.system_tokens));
});

/** Two files that fill a small window, and the model that has it. */
async function smallWindow(server: { readonly url: string }, context_window: number) {
  for (const name of [1, 2]) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(`μεγάλο${name}.txt`), `${lines.join("\n")}\n`);
  }
  const model = { id: "replay-model", context_window, max_output_tokens: 1_024 };
  const base_url = `${server.url}/v1`;
  shop.models({
    default: "replay/replay-model",
    providers: [{ id: "replay", dialect: "openai", base_url, models: [model] }],
  });
}

it("a compaction because the window is full says so, and the request after it sends all of the shorter conversation", async () => {
  expect((await shop.cli(["flags", "set", "context.compaction", "on"])).exit).toBe(0);
  const server = await shop.scene([
    read("μεγάλο1.txt", "c1"),
    read("μεγάλο2.txt", "c2"),
    read("a.txt", "c3"),
    says(text("Τα διάβασα.")),
  ]);
  await smallWindow(server, 14_500);
  const done = await shop.cli(["run", "Διάβασε τα αρχεία", "--json"]);
  await shop.cli(["flags", "set", "context.compaction", "off"]);
  expect(done.exit, done.err).toBe(0);
  expect(done.err).toContain("the conversation was shortened");

  const spans = await spansOfLastRun();
  const [compaction, ...others] = spans.filter(({ name }) => name === "harness.compaction");
  expect(others).toEqual([]);
  expect(compaction?.attributes).toMatchObject({
    ...{ outcome: "compacted", code: null, trigger: "window", recall_verified: true },
    summary_model_asked: false,
  });
  const { before_tokens, after_tokens } = compaction?.attributes ?? {};
  expect(after_tokens).toBeGreaterThan(0);
  expect(before_tokens).toBeGreaterThan(Number(after_tokens));
  const contexts = spans.filter(({ name }) => name === "harness.context.append");
  const [, , at, after] = contexts.map(({ attributes }) => attributes);
  expect(contexts[2]?.parent_span_id).toBe(compaction?.parent_span_id);
  // Only the call and its result are new in the last request: the shorter conversation went out with the one before.
  expect(Number(after?.history_tokens)).toBeLessThan(Number(at?.history_tokens));
  expect(Number(after?.appended_tokens)).toBeLessThan(Number(after?.history_tokens));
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
  await smallWindow(server, 17_000);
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
