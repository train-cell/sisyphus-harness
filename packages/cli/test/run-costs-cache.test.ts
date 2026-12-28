/**
 * `costs --run` says which request read less from the cache than the one before it, with what changed in front of it, and says it only
 * when the record knows (plan 7.3, 8.5). With the real program, a real kernel and the replay servers.
 */
import type { RunCosts } from "@harness/bff";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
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

describe("the cache in costs --run", () => {
  it("names the request that read less from the cache than the one before, and says that nothing it knows changed", async () => {
    await shop.modelSays([
      used(writes("cache.txt", "ναι\n"), 1_200, 1_000, 20),
      used(says(text("Τέλος.")), 1_300, 0, 10),
    ]);
    const words = ["-m", "accept-edits", "--check", "test -f cache.txt"];
    expect((await shop.cli(["run", "Γράψε το cache.txt", ...words])).exit).toBe(0);

    const told = await shop.cli(["costs", "--run", "last"]);
    expect(told.exit).toBe(0);
    expect(told.out).toContain(
      "Request 2 read 1,000 tokens fewer from the cache than the request before it.",
    );
    expect(told.out).toContain("Nothing in front of it changed that the harness knows of.");

    const json = (await shop.cli(["costs", "--run", "last", "--json"])).json() as RunCosts;
    expect(json.misses).toMatchObject([{ turn: 2, fewer: 1_000, causes: [], complete: true }]);
  });
});
