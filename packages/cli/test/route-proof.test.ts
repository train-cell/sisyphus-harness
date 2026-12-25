/** What finished work proves about a model (plan §8.2, H8): every task here is done by the real program, and the next choice reads what the kernel has counted. */
import { writeFileSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { many, twoModels } from "./support/two-models.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const run = (...words: string[]) => shop.cli(["run", ...words]);
const DONE = says(text("Έγινε."));
/** A task that is right when its file is there. Reading it needs no yes of a person. */
const task = (at: number) => ["-m", "accept-edits", "--check", `cat ${at}.txt`];
const work = (at: number) => [writes(`${at}.txt`, "ναι\n"), DONE];
const askedOf = (server: ReplayServer) => server.player.requests.length;

describe("a model that nobody uses by itself", () => {
  it("is taken when enough finished tasks have proven it, and not one task earlier", {
    timeout: 300_000,
  }, async () => {
    const both = await twoModels(shop, many(DONE, 3), work(0));
    const { small } = both;
    let { large } = both;
    const doneByLarge = async (at: number) => {
      large = large.goOn(cassetteOf(work(at)));
      const done = await run(`Διόρθωσε το ${at}`, "--model", "large/replay-model", ...task(at));
      expect([at, done.exit]).toEqual([at, 0]);
    };
    for (let at = 1; at <= 19; at += 1) await doneByLarge(at);
    const early = await run("Διόρθωσε το λάθος");
    expect(early.err).toContain("small/replay-model: it is the one that you use, and no model");
    await doneByLarge(20);
    // Another kind of work: what it has proven for repairs says nothing about that.
    const other = await run("Χώρισε το αρχείο", "--kind", "refactor");
    expect(other.err).toContain("small/replay-model: it is the one that you use");
    expect(askedOf(small)).toBe(2);
    large = large.goOn(cassetteOf([DONE]));
    const late = await run("Διόρθωσε το λάθος");
    expect(late.err).toContain("large/replay-model");
    expect(late.err).toContain("20 of 20");
    expect([late.exit, askedOf(small), askedOf(large)]).toEqual([0, 2, 1]);
    const why = await shop.cli(["explain", "last"]);
    expect(why.out).toContain("20 of 20");
    expect(why.out).toContain("it could also have been small/replay-model");
  });
});

describe("a model that may not do the task", () => {
  it("is named with every reason, from the choice to the record", async () => {
    const { small, large } = await twoModels(shop, [DONE], []);
    writeFileSync(
      `${shop.at.home}/config/models.json`,
      JSON.stringify({
        default: "small/replay-model",
        providers: [
          {
            ...{ id: "small", dialect: "openai", base_url: `${small.url}/v1` },
            models: [{ id: "replay-model", context_window: 64_000, max_output_tokens: 4_096 }],
          },
          {
            // It answers, and says that it reads far too little at once, and it is not one of those that the list may use.
            ...{ id: "large", dialect: "openai", base_url: `${large.url}/v1` },
            models: [{ id: "replay-model", context_window: 2_000, max_output_tokens: 1_000 }],
          },
        ],
        routing: { models: ["small/replay-model", "large/replay-model"] },
      }),
    );
    const done = await run("Πρόσθεσε σχόλιο and fix the typo", "--max-tokens", "100000");
    expect([done.exit, askedOf(small), askedOf(large)]).toEqual([0, 1, 0]);
    const why = await shop.cli(["explain", "last"]);
    expect(why.out).toMatch(
      /not large\/replay-model: the work has [\d,]+ tokens, and it reads 2000/,
    );
    expect(why.out).toContain("the task was seen as: bug fix, in Greek and English");
    // When no model may do it, each one is named with all that speaks against it, and nothing is sent.
    const nobody = await run("Πρόσθεσε σχόλιο", "--max-tokens", "3000");
    expect(nobody.exit).not.toBe(0);
    expect(nobody.err).toMatch(/small\/replay-model[\s\S]*large\/replay-model[^\n]*reads 2000/);
    expect([askedOf(small), askedOf(large)]).toEqual([1, 0]);
  });
});
