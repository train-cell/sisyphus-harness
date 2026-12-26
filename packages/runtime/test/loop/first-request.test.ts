/** The client of a provider is loaded with the first request (plan §7.8), so a stop and a failure can come while it is loaded. */
import { registerHooks } from "node:module";
import { afterAll, afterEach, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

/** Does this each time that Node.js loads this file. A program loads it once, so each client has one test here. */
function whileLoading(file: string, act: (times: number) => void) {
  let times = 0;
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith(file)) act(++times);
      return next(url, context);
    },
  });
  return { times: () => times, stop: () => hooks.deregister() };
}

it("a run that is stopped while the client is loaded ends at once: nothing leaves, and no budget is gone", async () => {
  const id = "local-stopped";
  const { server, adapter } = await replay("openai", [says(text("Έτοιμο"))], { id });
  const at = await Place.make();
  const stop = new AbortController();
  const load = whileLoading("/api/openai-completions.js", () => stop.abort());
  const { receipt } = await at.run(adapter, { signal: stop.signal });
  load.stop();
  expect([load.times(), receipt.terminal_state]).toEqual([1, "cancelled"]);
  expect(server.player.requests).toHaveLength(0);
  expect(receipt.usage).toMatchObject({ input_uncached_tokens: 0, output_tokens: 0 });
  const nothing = { reserved_tokens: 0, uncertain_tokens: 0, settled_tokens: 0 };
  expect(await at.usedAt(id)).toMatchObject(nothing);
});

it("a client that could not be loaded is loaded again by the next attempt, and only that one counts", async () => {
  const id = "local-failed";
  const { server, adapter } = await replay("anthropic", [says(text("Έτοιμο"))], { id });
  const at = await Place.make();
  const load = whileLoading("/api/anthropic-messages.js", (times) => {
    if (times === 1) throw new Error("too many open files");
  });
  const { receipt } = await at.run(adapter);
  load.stop();
  expect([load.times(), receipt.terminal_state]).toEqual([2, "succeeded"]);
  expect(server.player.requests).toHaveLength(1);
  expect(await at.usedAt(id)).toMatchObject({ reserved_tokens: 0, refunded_entries: 0 });
});
