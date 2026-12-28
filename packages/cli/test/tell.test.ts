/** `tell` (plan §7.6): words for a task that works, from another terminal. The kernel, the runs and both terminals are real, the model is played. */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { sendTo } from "../src/commands/tell.ts";
import { shortId } from "../src/runs.ts";
import { killedAtWork } from "./support/cut-off.ts";
import { switchOff, switchOn } from "./support/team.ts";
import { Thinking } from "./support/two-models.ts";
import { needsYes, Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

/** The model thinks before its first call, and then reads a file and answers. */
async function atWork(...more: unknown[]) {
  const model = new Thinking();
  const first = calls(text("Κοιτάζω.", 1), call("c1", "read"), args({ path: "a.txt" }));
  const server = await shop.scene([first, ...more, says(text("Έτοιμο."))], { sleep: model.sleep });
  return { model, server };
}
const wordsOf = (request: unknown) => JSON.stringify(request);
const inOne = (all: string) => all.replace(/\s+/g, " ");

describe("tell", () => {
  it("puts words into the task that works, which reads them before its next step, and gives no right by them", async () => {
    const { model, server } = await atWork();
    const working = shop.cli(["run", "Διάβασε το a.txt"]);
    await until(() => server.player.requests.length === 1);
    const said = await shop.cli(["tell", "last", "μόνο", "οι γραμμές με ένα", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const { session_id, run_id } = said.json() as { session_id: string; run_id: string };
    expect(server.player.requests).toHaveLength(1);
    model.goOn();
    expect((await working).exit).toBe(0);
    expect(wordsOf(server.player.requests[1]?.request)).toContain("μόνο οι γραμμές με ένα");
    const run = await shop.at.system.call("run.get", { run_id });
    expect([run.session_id, run.contract.goal]).toEqual([session_id, "Διάβασε το a.txt"]);

    // It has ended now: nothing is sent or kept, and the way on is said.
    const late = await shop.cli(["tell", session_id.slice(0, 14), "κι άλλο"]);
    const ended = sendTo(shop.at.system, { session_id, run_id }, "τώρα που τελείωσε");
    await expect(ended).rejects.toThrow("had ended before it could read this");
    expect([late.exit, inOne(late.err).includes(`run --session ${session_id}`)]).toEqual([2, true]);
    const target = `session/${session_id}`;
    const { length } = await shop.at.system.call("ledger.outbox_pending", { target, limit: 10 });
    expect(length).toBe(0);
  });

  it("takes the words from a pipe with -", async () => {
    const { model, server } = await atWork();
    const working = shop.cli(["run", "Διάβασε το a.txt"]);
    await until(() => server.player.requests.length === 1);
    const said = await shop.cli(["tell", "last", "-"], { input: "πρώτη γραμμή\nδεύτερη\n" });
    expect(said.exit, said.err).toBe(0);
    model.goOn();
    expect((await working).exit).toBe(0);
    expect(wordsOf(server.player.requests[1]?.request)).toContain(
      JSON.stringify("πρώτη γραμμή\nδεύτερη").slice(1, -1),
    );
  });

  it("is seen in the terminal where the task works", async () => {
    const { model, server } = await atWork();
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    const works = at.desk.submit("Διάβασε το a.txt");
    await until(() => server.player.requests.length === 1);
    expect((await shop.cli(["tell", "last", "κράτα το σύντομο"])).exit).toBe(0);
    model.goOn();
    await works;
    expect(at.lines).toContain("steer: κράτα το σύντομο");
  });

  it("answers no question of the rules: the task waits for a yes or a no as before", async () => {
    const server = await shop.scene([needsYes(), says(text("Δεν έγινε."))]);
    const waits = shop.cli(["run", "Τι ώρα είναι;", "--wait-minutes", "2"]);
    const code = await shop.questionCode();
    expect((await shop.cli(["tell", "last", "ναι, το επιτρέπω"])).exit).toBe(0);
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    expect(questions.map(({ short_code }) => short_code)).toEqual([code]);
    expect(server.player.requests).toHaveLength(1);
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await waits;
    expect(wordsOf(server.player.requests[1]?.request)).toContain("ναι, το επιτρέπω");
  });

  it("sends nothing to a task whose program is gone, and says how to go on with it", async () => {
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedAtWork(shop, "Σκέψου πολύ");
    const said = await shop.cli(["tell", "last", "κι αυτό"]);
    expect([said.exit, inOne(said.err).includes(`resume ${shortId({ run_id: id })}`)]).toEqual([
      2,
      true,
    ]);
    const { session_id } = await shop.at.system.call("run.get", { run_id: id });
    const target = `session/${session_id}`;
    expect(await shop.at.system.call("ledger.outbox_pending", { target, limit: 10 })).toEqual([]);
    expect((await shop.cli(["cancel", id])).exit).toBe(0);
  });

  it("sends nothing to a task that several agents do, because none of them would read it", async () => {
    const model = new Thinking();
    const server = await shop.scene([says(text("Σχέδιο.", 1))], { sleep: model.sleep });
    await switchOn(shop, "planned");
    const working = shop.cli(["run", "Φτιάξε το", "--mode", "accept-edits", "--plan-first"]);
    await until(() => server.player.requests.length === 1);
    const said = await shop.cli(["tell", "last", "κι αυτό"]);
    const [lead] = (await shop.at.system.call("run.list", { open: true })).runs.filter(
      ({ parent_run_id }) => parent_run_id === null,
    );
    const target = `session/${lead?.session_id}`;
    const waiting = await shop.at.system.call("ledger.outbox_pending", { target, limit: 10 });
    expect((await shop.cli(["cancel", lead?.run_id ?? ""])).exit).toBe(0);
    model.goOn();
    await working;
    await switchOff(shop, "planned");
    expect([said.exit, inOne(said.err).includes("several agents")], said.err).toEqual([2, true]);
    expect(waiting).toEqual([]);
  });

  it("says nothing into the conversation of a job", async () => {
    await atWork();
    const { session_id } = await shop.at.system.call("ledger.session_create", {
      ...{ surface: "cron", mode: "ask", model_profile: "replay/replay-model", project_id: "p" },
    });
    const said = await shop.cli(["tell", session_id, "κι αυτό"]);
    expect([said.exit, inOne(said.err).includes("only the job works in it")]).toEqual([2, true]);
  });

  it("refuses what is empty or too long before anything is asked", async () => {
    await atWork();
    const long = "α".repeat(100_001);
    for (const [words, why] of [
      [["last", " "], "say what the task is to hear"],
      [["last", long], "at most 100000 letters"],
      [["last"], "WORDS"],
      [["no-such", "x"], "no-such"],
    ] as const) {
      const said = await shop.cli(["tell", ...words]);
      expect([said.exit, inOne(said.err).includes(why)], said.err).toEqual([2, true]);
    }
  });

  it("sends the text of a command that is named, as the line of the screen does", async () => {
    const { model, server } = await atWork();
    mkdirSync(shop.inProject(".claude/commands"), { recursive: true });
    writeFileSync(shop.inProject(".claude/commands/words.md"), "Κανένα επίθετο.\n");
    const working = shop.cli(["run", "Διάβασε το a.txt"]);
    await until(() => server.player.requests.length === 1);
    expect((await shop.cli(["tell", "last", "/no-such"])).exit).toBe(2);
    expect((await shop.cli(["tell", "last", "/words"])).exit).toBe(0);
    model.goOn();
    await working;
    expect(wordsOf(server.player.requests[1]?.request)).toContain("Κανένα επίθετο.");
  });
});
