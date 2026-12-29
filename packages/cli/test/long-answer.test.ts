/**
 * A long answer of a model at the terminal (plan §5.4, §14). The kernel sends a reader who is more than a thousand events behind no events, only the
 * word that there were some. A person at the terminal still has to see every word: the answer is what they asked for.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

/** As a quick model sends it: many small pieces, each an event of its own. */
const WORDS = Array.from({ length: 24_000 }, (_, at) => `λέξη${at}`);
/** The words that are missing, or stand at another place. The whole text would fill the report of a red test. */
const missingIn = (shown: string): string[] => {
  const seen = shown.split(/\s+/u).filter((word) => /^λέξη\d+$/u.test(word));
  return WORDS.filter((word, at) => seen[at] !== word);
};

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await shop.close();
  await closeReplays();
});

describe("a long answer at the terminal", () => {
  it("is shown whole by the run that makes it and by whoever watches it afterwards", async () => {
    await shop.scene([says(...WORDS.map((word) => text(`${word} `)))]);
    const run = await shop.cli(["run", "Πες μου πολλά"]);
    expect(run.exit, run.err).toBe(0);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    // The case is there at all: more events than the kernel lets a reader be behind.
    const run_id = runs[0]?.run_id ?? "";
    const { last_seq } = await shop.at.system.call("run.get", { run_id });
    expect(last_seq).toBeGreaterThan(2_000);
    expect(missingIn(run.out)).toEqual([]);
    const watched = await shop.cli(["watch", "last"]);
    expect(watched.exit, watched.err).toBe(0);
    expect(missingIn(watched.out)).toEqual([]);
  });
});
