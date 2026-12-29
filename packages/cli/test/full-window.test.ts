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

async function smallModel(turns: unknown[]) {
  const server = await shop.scene(turns);
  const model = { id: "replay-model", context_window: 16_384, max_output_tokens: ANSWER };
  const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
  shop.models({ default: "replay/replay-model", providers: [{ ...provider, models: [model] }] });
  return server.player;
}
/** What a request leaves for the answer, as it stood in its body. */
const answerOf = ({ request }: { request: { options: Record<string, unknown> } }): unknown =>
  request.options.maxTokens;

it("is shortened by the rules at the full window, so that every request has room for its answer", async () => {
  const names = Array.from({ length: 8 }, (_, at) => `αρχείο${at}.txt`);
  const player = await smallModel([
    ...names.map((path, at) => calls(call(`c${at}`, "read"), args({ path }))),
    says(text("Όλα έχουν γραμμές.")),
  ]);
  for (const name of names) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(name), `${lines.join("\n")}\n`);
  }
  const done = await shop.cli(["run", GOAL]);
  expect(done.exit, flat(done)).toBe(0);
  expect(flat(done)).toContain("the conversation was shortened");
  expect(player.requests).toHaveLength(names.length + 1);
  expect(player.requests.map(answerOf)).toEqual(player.requests.map(() => ANSWER));
  // The goal is still there, word for word.
  expect(JSON.stringify(player.requests.at(-1))).toContain(GOAL);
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
