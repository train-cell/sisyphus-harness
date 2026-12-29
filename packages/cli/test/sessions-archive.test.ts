/** `sessions archive`: a conversation leaves the lists and stays in the history and on the disk; `--back` brings it again. Real program, kernel and runs; the model is played. */
import type { RunSummary } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Conversations } from "../src/show/standing.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const listed = async (...words: string[]) =>
  (await shop.cli(["sessions", "--json", "--limit", "500", ...words])).json() as Conversations;
const idsOf = (found: Conversations) => found.sessions.map(({ session_id }) => session_id);
/** The conversation of the run with this goal. */
async function sessionOf(goal: string): Promise<string> {
  const { runs } = (await shop.at.system.call("run.list", { limit: 500 })) as {
    runs: RunSummary[];
  };
  return runs.find((run) => run.goal === goal)?.session_id ?? "";
}
const archive = (...words: string[]) => shop.cli(["sessions", "archive", ...words]);

describe("sessions archive", () => {
  it("takes a conversation out of the list, and keeps it in the history and in the kernel", async () => {
    await shop.scene([says(text("Ένα."))]);
    expect((await shop.cli(["run", "Πρώτο προς αρχείο;"])).exit).toBe(0);
    const session_id = await sessionOf("Πρώτο προς αρχείο;");
    expect(idsOf(await listed())).toContain(session_id);

    const done = await archive(session_id);
    expect(done.exit, done.err).toBe(0);
    expect(done.out).toContain(session_id.slice(0, 20));
    expect(idsOf(await listed())).not.toContain(session_id);
    expect((await shop.cli(["sessions"])).out).not.toContain(session_id.slice(0, 20));
    expect(idsOf(await listed("--archived"))).toContain(session_id);

    // Nothing is deleted: the conversation is still in the kernel, and its run is in the history.
    const { sessions } = (await shop.at.system.call("ledger.session_list", { limit: 500 })) as {
      sessions: { session_id: string }[];
    };
    expect(sessions.map((one) => one.session_id)).toContain(session_id);
    const history = (await shop.cli(["history", "--json", "--limit", "500"])).json() as {
      runs: { goal: string }[];
    };
    expect(history.runs.map(({ goal }) => goal)).toContain("Πρώτο προς αρχείο;");
  });

  it("takes the one whose whole ID was typed, also when another one begins like that, and none for a beginning of both", async () => {
    await shop.scene([says(text("Ναι."))]);
    for (const session_id of ["session-one", "session-one-more"])
      await shop.at.system.call("ledger.session_create", {
        ...{ session_id, surface: "tui", mode: "ask", model_profile: "replay/replay-model" },
      });
    const both = await archive("session-on");
    expect([both.exit, both.err]).toEqual([2, expect.stringContaining("Type more of it")]);
    const done = await archive("session-one");
    expect(done.exit, done.err).toBe(0);
    expect(idsOf(await listed("--archived"))).toContain("session-one");
    expect(idsOf(await listed("--archived"))).not.toContain("session-one-more");
  });

  it("puts it back into the list with --back, and no longer lists it as archived", async () => {
    await shop.scene([says(text("Δύο."))]);
    expect((await shop.cli(["run", "Δεύτερο προς αρχείο;"])).exit).toBe(0);
    const session_id = await sessionOf("Δεύτερο προς αρχείο;");
    expect((await archive(session_id)).exit).toBe(0);
    expect(idsOf(await listed())).not.toContain(session_id);

    const back = await archive(session_id, "--back");
    expect(back.exit, back.err).toBe(0);
    expect(idsOf(await listed())).toContain(session_id);
    expect(idsOf(await listed("--archived"))).not.toContain(session_id);
  });

  it("refuses a conversation that waits for the person, so that its question does not leave the list", async () => {
    await shop.scene([bash("touch zeta"), says(text("Έγινε."))]);
    const going = shop.cli(["run", "Φτιάξε το zeta", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    const session_id = await sessionOf("Φτιάξε το zeta");

    const refused = await archive(session_id);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("waits for you");
    expect(refused.err).toContain(code);
    expect(idsOf(await listed())).toContain(session_id);
    expect(idsOf(await listed("--archived"))).not.toContain(session_id);

    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
  });

  it("finds the conversation by its name, and says what it does not know", async () => {
    await shop.scene([says(text("Τρία."))]);
    expect((await shop.cli(["run", "Τρίτο προς αρχείο;"])).exit).toBe(0);
    const session_id = await sessionOf("Τρίτο προς αρχείο;");
    expect((await shop.cli(["sessions", "name", session_id, "Αρχείο", "Τρία"])).exit).toBe(0);
    expect((await archive("Αρχείο Τρία")).exit).toBe(0);
    expect(idsOf(await listed())).not.toContain(session_id);

    expect((await archive()).exit).toBe(2);
    const unknown = await archive("sess-no-such-conversation");
    expect(unknown.exit).toBe(2);
    expect(unknown.err).toContain("no conversation");
  });
});
