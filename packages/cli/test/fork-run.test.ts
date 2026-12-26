/** A run after a fork, over the real kernel: it asks again for what the first conversation was allowed, and it has a budget of its own
 * (plan H13, card M7.3#2). The model is a replay server; the answers to the questions are the person's. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The short code of a question that is open now, or null when none opens within the time. */
async function questionWithin(ms: number): Promise<string | null> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    if (questions[0] !== undefined) return questions[0].short_code;
    await new Promise((done) => setTimeout(done, 50));
  }
  return null;
}

describe("a run after a fork", () => {
  it("asks again for a command that the first conversation was allowed, and runs on a budget of its own", async () => {
    // The first run: its shell command asks, and the person says yes once. It takes two turns.
    await shop.scene([bash("touch ένα.txt", "c1"), says(text("Έγινε ένα."))]);
    const first = shop.cli([
      "run",
      "Κάνε το πρώτο",
      "-m",
      "accept-edits",
      "--wait-minutes",
      "5",
      "--json",
    ]);
    const firstCode = await questionWithin(60_000);
    expect(firstCode).not.toBeNull();
    expect((await shop.cli(["approve", firstCode ?? "", "--yes"])).exit).toBe(0);
    expect((await first).exit).toBe(0);

    const made = (await shop.cli(["fork", "last", "--turn", "1", "--json"])).json() as {
      session_id: string;
    };

    // The run in the fork: the same command again. Two turns are its whole budget, the two that the first run used
    // as well: a budget that counted the conversation would stop it after its first turn.
    await shop.modelSays([bash("touch δύο.txt", "c2"), says(text("Έγινε δύο."))]);
    const second = shop.cli([
      "run",
      "Κάνε το πάλι",
      "--session",
      made.session_id,
      "-m",
      "accept-edits",
      "--max-turns",
      "2",
      "--wait-minutes",
      "5",
      "--json",
    ]);
    // Nothing of the first conversation's yes comes along: the command asks again, with a question of its own.
    const again = await questionWithin(20_000);
    expect(again).not.toBeNull();
    expect(again).not.toBe(firstCode);
    expect((await shop.cli(["approve", again ?? "", "--yes"])).exit).toBe(0);
    const done = await second;
    expect([done.exit, done.err]).toEqual([0, expect.any(String)]);

    const runs = (await shop.at.system.call("run.list", { session_id: made.session_id, limit: 5 }))
      .runs as { state: string; state_reason: string | null }[];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "succeeded" });
  });
});
