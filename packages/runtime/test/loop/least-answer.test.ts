/**
 * A form of request that takes no answer shorter than some tokens: the budget of a run holds the least that it takes, or the run ends
 * before anything is sent. `/v1/responses` takes 16 (https://developers.openai.com/api/reference/resources/responses/methods/create, read on
 * 2026-12-28).
 */
import { afterAll, afterEach, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/loop/settings.ts";
import { leastAnswerOf, weightOf } from "../../src/providers/weight.ts";
import { closeRawServers, rawServer } from "../support/raw-server.ts";
import { adapterFor } from "../support/replay.ts";
import { begun, over, responsesSse, words } from "../support/responses-server.ts";
import { closePlaces, closeTasks, run } from "../support/task.ts";

afterEach(closeRawServers);
afterEach(closePlaces);
afterAll(closeTasks);

/** A run that wants answers of five tokens and may use so many in all. */
async function runWith(max_tokens: number) {
  const server = await rawServer({
    body: responsesSse([begun, ...words(0, "ναι"), over("completed")]),
  });
  const { receipt } = await run(adapterFor("openai-responses", server.url), {
    contract: { caps: { max_tokens } },
    settings: { ...DEFAULT_SETTINGS, maxOutputTokens: 5 },
  });
  const [seen] = server.seen;
  const body = seen === undefined ? null : JSON.parse(seen.body);
  return { receipt, body, sent: server.seen.length };
}

it("sixteen tokens are the least at /v1/responses, also for a provider that has another form beside it", () => {
  expect(leastAnswerOf(["openai-responses"])).toBe(16);
  expect(leastAnswerOf(["openai", "openai-responses"])).toBe(16);
  expect(leastAnswerOf(["openai"])).toBe(1);
  expect(leastAnswerOf(["anthropic"])).toBe(1);
});

it("the last sixteen tokens of a budget are enough for an answer, and fifteen send nothing", async () => {
  const free = await runWith(1_000_000);
  expect(free.body.max_output_tokens).toBe(16);
  // What the request itself weighs. The two runs after this one send the same letters.
  const { tokens } = weightOf(free.body);
  const enough = await runWith(tokens + 16);
  expect([enough.sent, enough.body.max_output_tokens]).toEqual([1, 16]);
  expect(weightOf(enough.body).tokens).toBe(tokens);
  const short = await runWith(tokens + 15);
  expect(short.sent).toBe(0);
  expect(short.receipt).toMatchObject({
    terminal_state: "budget_exhausted",
    state_reason: "token_limit",
    usage: { input_uncached_tokens: 0, output_tokens: 0 },
  });
});
