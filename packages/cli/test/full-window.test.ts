/**
 * A conversation that fills the window of its model, with the switches of a new home (plan §7.3 "An essential instruction is never cut
 * silently", H6). Real runs over the real kernel.
 * stands in: the replay server, for a model on this computer with a small window.
 */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, runsIn } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

const ANSWER = 1_024;
const GOAL = "Διάβασε όλα τα αρχεία και πες μου τι κοινό έχουν";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

async function smallModel(turns: unknown[], context_window = 16_384, max_output_tokens = ANSWER) {
  const server = await shop.scene(turns);
  const model = { id: "replay-model", context_window, max_output_tokens };
  const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
  shop.models({ default: "replay/replay-model", providers: [{ ...provider, models: [model] }] });
  return server.player;
}
/** What a request leaves for the answer, as it stood in its body. */
const answerOf = ({ request }: { request: { options: Record<string, unknown> } }): unknown =>
  request.options.maxTokens;

/** Eight files that the model reads one after the other, and then says a word. */
const names = Array.from({ length: 8 }, (_, at) => `αρχείο${at}.txt`);
const reads = [
  ...names.map((path, at) => calls(call(`c${at}`, "read"), args({ path }))),
  says(text("Όλα έχουν γραμμές.")),
];
function writeFiles(): void {
  for (const name of names) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(name), `${lines.join("\n")}\n`);
  }
}

it("is shortened by the rules at the full window, so that every request has room for its answer", async () => {
  const player = await smallModel(reads);
  writeFiles();
  const done = await shop.cli(["run", GOAL]);
  expect(done.exit, flat(done)).toBe(0);
  expect(flat(done)).toContain("the conversation was shortened");
  expect(player.requests).toHaveLength(names.length + 1);
  expect(player.requests.map(answerOf)).toEqual(player.requests.map(() => ANSWER));
  // The goal is still there, word for word.
  expect(JSON.stringify(player.requests.at(-1))).toContain(GOAL);
});

it("is not full before that: only the answer that is asked for is kept free, and not the longest one of the model", async () => {
  // Such a model says that its answer can be as long as its window. A request asks it for 8,192 tokens.
  const player = await smallModel(reads, 65_536, 65_536);
  writeFiles();
  const done = await shop.cli(["run", GOAL]);
  expect(done.exit, flat(done)).toBe(0);
  expect(player.requests.map(answerOf)).toEqual(player.requests.map(() => 8_192));
  expect(flat(done)).not.toContain("the conversation was shortened");
  const now = (await shop.cli(["context", "--json"])).json() as { answer: number; free: number };
  // It has more in it than fits beside half of the window.
  expect(now.answer).toBe(8_192);
  expect(now.free).toBeLessThan(65_536 / 2 - now.answer);
});

it("ends the run before the request when nothing can be made shorter, and says what to do", async () => {
  const player = await smallModel([says(text("Ν"))]);
  const long = Array.from({ length: 6_000 }, (_, at) => `λέξη${at}`).join(" ");
  const done = await shop.cli(["run", long]);
  expect(done.exit, flat(done)).toBe(1);
  // No request for one single letter has left.
  expect(player.requests).toHaveLength(0);
  expect(flat(done)).toContain(
    "✗ the request was not sent: the conversation leaves no room for an answer in the window of the model (16384 tokens)",
  );
  expect(flat(done)).toContain("The conversation is longer than this model reads at once");
  expect((await runsIn(shop)).at(-1)).toMatchObject({
    ...{ state: "failed", state_reason: "request_too_large" },
  });
});
