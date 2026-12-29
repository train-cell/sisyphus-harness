/** The children of a turn (plan §15): model attempts and tool calls, as the real program writes them. */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { lastSpans, type Span } from "./spans.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const spansOfLastRun = () => lastSpans(shop);

/** The model attempts of the last run, oldest first. */
async function attemptsOfLastRun(): Promise<Span[]> {
  return (await spansOfLastRun()).filter((span) => span.name === "harness.llm.call");
}

it("every model attempt and every tool call of a turn names that turn as its parent", async () => {
  await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγραψα το β.txt."))]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", "Γράψε το β.txt"])).exit).toBe(3);

  const spans = await spansOfLastRun();
  const turns = spans.filter((span) => span.name === "harness.turn");
  const attempts = spans.filter((span) => span.name === "harness.llm.call");
  const tools = spans.filter((span) => span.name === "harness.tool.exec");

  // One request per turn, so one attempt per turn; each one is a child of its own turn.
  expect(attempts.map((span) => span.parent_span_id)).toEqual(turns.map((span) => span.span_id));
  expect(tools.map((span) => span.parent_span_id)).toEqual([turns[0]?.span_id]);
  expect(tools[0]?.attributes.tool_name).toBe("write");
});

/** A provider that reports two counts and no cache numbers: the cache is unknown, so it is null (never zero). */
const reported = (pieces: unknown[]) => ({
  chunks: pieces,
  finish: "stop",
  usage: { dialect: "openai", prompt_tokens: 120, completion_tokens: 30 },
});

it("one piece of text gives a null decode speed, and the attempt says what it got", async () => {
  await shop.scene([writes("γ.txt", "τρία\n"), reported([text("Έγινε.")])]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", "Γράψε το γ.txt"])).exit).toBe(3);

  const answer = (await attemptsOfLastRun()).at(-1);
  expect(answer?.attributes.provider_id).toBe("replay");
  expect(answer?.attributes.model_id).toBe("replay-model");
  expect(typeof answer?.attributes.ttft_ms).toBe("number");
  expect(answer?.attributes.decode_tps).toBeNull();
  expect(answer?.attributes.prompt_tokens).toBe(120);
  expect(answer?.attributes.completion_tokens).toBe(30);
  // The provider reports no cache numbers, so the cached tokens are unknown, not zero.
  expect(answer?.attributes.cached_tokens).toBeNull();
  expect(answer?.attributes.finish_reason).toBe("stop");
});

it("the decode speed runs from the first piece to the last one", async () => {
  await shop.scene([writes("δ.txt", "τέσσερα\n")]);
  // stands in: a model provider that gives its pieces with real gaps, as a real one does. The replay of the other tests skips the waits.
  const provider = await replay(
    "openai",
    [writes("δ.txt", "τέσσερα\n"), reported([text("Έγινε. ", 0), text("Τέλος.", 200)])],
    {},
    { sleep: (ms) => new Promise<void>((done) => setTimeout(done, ms)) },
  );
  shop.models({
    default: "replay/replay-model",
    providers: [
      {
        id: "replay",
        dialect: "openai",
        base_url: `${provider.server.url}/v1`,
        models: [{ id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 }],
      },
    ],
  });
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", "Γράψε το δ.txt"])).exit).toBe(3);

  const answer = (await attemptsOfLastRun()).at(-1);
  const decode = answer?.attributes.decode_tps;
  expect(typeof decode).toBe("number");
  // 30 tokens over a gap of 200 ms, read on a clock of milliseconds: between about 15 and 200 tokens per second.
  expect(decode as number).toBeGreaterThanOrEqual(15);
  expect(decode as number).toBeLessThanOrEqual(200);
});
