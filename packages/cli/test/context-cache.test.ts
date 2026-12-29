/** `context` says how much of the newest request the provider read from its cache, and names a miss against the request before (plan 7.3). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type ContextNow, contextNowText } from "../src/show/context-now.ts";
import { plainLook } from "../src/show/look.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const used = (turn: object, prompt_tokens: number, cached_tokens: number, out: number) => ({
  ...turn,
  usage: { dialect: "openai", prompt_tokens, completion_tokens: out, cached_tokens },
});

describe("context and the cache", () => {
  it("says how much of the newest request came from the cache, and why it read less than the request before", async () => {
    await shop.modelSays([
      used(writes("ctx.txt", "ναι\n"), 1_200, 1_000, 20),
      used(says(text("Τέλος.")), 1_300, 0, 10),
    ]);
    const words = ["-m", "accept-edits", "--check", "test -f ctx.txt"];
    expect((await shop.cli(["run", "Γράψε το ctx.txt", ...words])).exit).toBe(0);

    const told = await shop.cli(["context", "last"]);
    expect(told.exit, told.err).toBe(0);
    expect(told.out).toContain("The provider read 0 tokens of the newest request from its cache.");
    expect(told.out).toContain(
      "Request 2 read 1,000 tokens fewer from the cache than the request before it.",
    );
  });

  it("says nothing about the cache when the provider did not say how much it read", () => {
    const base: ContextNow = {
      run_id: "0123456789abcdef",
      session_id: "session-1",
      window: 100_000,
      answer: 8_000,
      free: 90_000,
      parts: [{ name: "prompt", tokens: 1_000 }],
      was_shortened: false,
      cache: { cached: null, miss: null },
    };
    const look = plainLook(80, "en");
    expect(contextNowText(base, look)).toContain(
      "The provider says nothing about its cache for the newest request.",
    );
    expect(contextNowText({ ...base, cache: undefined }, look)).not.toContain("its cache");
  });
});
