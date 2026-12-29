/**
 * `costs --run` says which request read less from the cache than the one before it, with what changed in front of it, and says it only
 * when the record knows (plan 7.3, 8.5). With the real program, a real kernel and the replay servers.
 */
import type { RunCosts } from "@harness/bff";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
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

  // Each form has other names for the same numbers: Anthropic counts what it reads from its cache beside the rest, and OpenAI inside of it.
  it.each([
    [
      "anthropic",
      "",
      (fresh: number, read: number) => ({
        ...{ dialect: "anthropic", input_tokens: fresh, cache_read_input_tokens: read },
        ...{ cache_creation_input_tokens: 0, output_tokens: 10 },
      }),
    ],
    [
      "openai-responses",
      "/v1",
      (fresh: number, read: number) => ({
        ...{ dialect: "openai", prompt_tokens: fresh + read, cached_tokens: read },
        completion_tokens: 10,
      }),
    ],
  ] as const)(
    "reads the cache of %s in the names that this form gives it",
    async (dialect, path, counts) => {
      const turns = [
        { ...writes("cache.txt", "δύο\n"), usage: counts(200, 1_000) },
        { ...says(text("Τέλος.")), usage: counts(900, 400) },
      ];
      const { server } = await replay(dialect, turns);
      const models = [{ id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 }];
      const other = { id: "other", dialect, base_url: `${server.url}${path}`, models };
      shop.models({ default: "other/replay-model", providers: [other] });
      const words = ["-m", "accept-edits", "--check", "test -f cache.txt"];
      const ran = await shop.cli(["run", "Γράψε το cache.txt", ...words]);
      expect(ran.exit, ran.err).toBe(0);

      const json = (await shop.cli(["costs", "--run", "last", "--json"])).json() as RunCosts;
      expect(json.misses).toMatchObject([{ turn: 2, fewer: 600, causes: [], complete: true }]);
      const told = await shop.cli(["costs", "--run", "last"]);
      expect(told.out).toContain("Request 2 read 600 tokens fewer from the cache");
      const now = await shop.cli(["context", "last"]);
      expect(now.out).toContain(
        "The provider read 400 tokens of the newest request from its cache.",
      );
      // What was read from the cache is no part of what was read anew.
      expect(ran.out + ran.err).toContain("2,500 tokens read (1,400 tokens from the cache)");
    },
  );
});
