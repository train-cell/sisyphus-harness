/** What one can do with a run afterwards: go on with it, look into it and ask why (plan H1, H12). */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
/** The kernel gives a run away five seconds after its worker is gone. */
const LOST_MS = 5_500;
let shop: Workshop;
const running = new Set<ChildProcess>();

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(async () => {
  for (const child of running) child.kill("SIGKILL");
  await shop.close();
});

const newest = async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  return runs[0]?.run_id ?? "";
};

/** A run whose program is killed while it waits for an answer. */
async function cutOff(goal: string): Promise<string> {
  const { PATH = "", TMPDIR = "" } = process.env;
  const child = spawn(process.execPath, [PROGRAM, "run", goal, "--wait-minutes", "5"], {
    env: { PATH, TMPDIR, ...shop.env },
    cwd: shop.root,
    stdio: "ignore",
  });
  running.add(child);
  const gone = new Promise((done) => child.once("close", done));
  await shop.questionCode();
  const run_id = await newest();
  const early = await shop.cli(["resume", run_id]);
  expect([early.exit, early.err]).toEqual([
    2,
    expect.stringContaining("somebody works on this run"),
  ]);
  child.kill("SIGKILL");
  await gone;
  running.delete(child);
  await new Promise((done) => setTimeout(done, LOST_MS));
  return run_id;
}

describe("resume", () => {
  it("goes on with a run whose program was killed, and makes no call twice", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Δεν έγινε, το λέω."))]);
    const run_id = await cutOff("Φτιάξε το x");
    const done = await shop.cli(["resume", run_id, "--json"]);
    expect(done.json()).toMatchObject({ run_id, answer: "Δεν έγινε, το λέω." });
    expect(done.exit).toBe(0);
    expect(done.err).toContain("an old question is closed with a no");
    expect(existsSync(shop.inProject("x"))).toBe(false);
    expect(server.player.requests).toHaveLength(2);
    expect(JSON.stringify(server.player.requests[1])).toContain("It was not run");
    const again = await shop.cli(["resume", run_id]);
    expect([again.exit, again.err]).toEqual([2, expect.stringContaining("has ended (succeeded)")]);
    const told = await shop.cli(["inspect", run_id]);
    expect(told.out).toContain("taken over by another worker 1 time");
  });

  it("does not take a run to a provider that it may not use", async () => {
    await shop.scene([bash("touch x"), says(text("Ναι."))]);
    const run_id = await cutOff("Φτιάξε το x");
    const provider = (id: string, port: number) => ({
      id,
      dialect: "openai",
      base_url: `http://127.0.0.1:${port}/v1`,
      models: [{ id: "m" }],
    });
    shop.models({ default: "other/m", providers: [provider("other", 9)] });
    const done = await shop.cli(["resume", run_id, "--model", "other/m"]);
    expect([done.exit, done.err]).toEqual([2, expect.stringContaining("may only use replay")]);
    expect((await shop.at.system.call("run.get", { run_id })).receipt).toBeUndefined();
    expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
  });
});

describe("inspect and explain", () => {
  it("tell each turn, what the model had, and what did not happen", async () => {
    await shop.scene([
      writes("β.txt", "δύο\n"),
      bash("exit 3", "c2"),
      says(text("Έγραψα το β.txt.")),
    ]);
    const goal = "Γράψε το β.txt";
    const done = await shop.cli(["run", goal, "-m", "accept-edits", "--check", "test -f β.txt"]);
    expect(done.exit).toBe(0);
    const story = await shop.cli(["inspect", "last"]);
    expect(story.exit).toBe(0);
    for (const part of [
      goal,
      "model replay/replay-model",
      "Turn 1",
      "Turn 3",
      "β.txt",
      "✗",
      "✓ named-1",
    ])
      expect(story.out).toContain(part);
    expect(story.out).not.toContain("Turn 4");

    const turn = await shop.cli(["inspect", "last", "--turn", "2"]);
    expect(turn.out).toContain("prompt and tools");
    expect(turn.out).toContain("main at ");
    // The goal, the date, the state of git, the first answer, the result of its call and the new state of git.
    expect(turn.out).toContain("6 messages");
    const json = (await shop.cli(["inspect", "last", "--turn", "2", "--json"])).json();
    expect(json).toMatchObject({ turn: { number: 2, calls: [{ tool: "bash", ok: false }] } });
    const none = await shop.cli(["inspect", "last", "--turn", "9"]);
    expect([none.exit, none.err]).toEqual([2, expect.stringContaining("the turns 1 to 3")]);

    const why = await shop.cli(["explain", "last"]);
    for (const part of [
      "replay/replay-model: the one that you have chosen",
      "nothing left this computer",
      "AGENTS.md",
      "3 turns of ",
      "bash: ",
      "a model on this computer, no price",
    ])
      expect(why.out).toContain(part);
    expect(why.out).not.toContain(shop.root);
    for (const columns of [40, 60, 120]) {
      const { out } = await shop.cli(["explain", "last"], { columns, isTerminal: true });
      const lines = stripVTControlCharacters(out).split("\n");
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(columns);
    }
  });

  it("follow a conversation through its runs", async () => {
    await shop.scene([says(text("Το όνομα είναι Σίσυφος."))]);
    await shop.cli(["run", "Πώς λέγεται;"]);
    await shop.modelSays([says(text("Από τον μύθο."))]);
    const second = await shop.cli(["run", "Από πού;", "--continue"]);
    expect(second.err).toBe("");
    const why = await shop.cli(["explain", "last"]);
    expect(why.out).toContain("the conversation up to turn 1");
    // Goal, date and git of both runs, and the answer between them.
    const { out } = await shop.cli(["inspect", "last", "--turn", "1"]);
    expect(out).toContain("7 messages");
  });

  it("say it when there is no such run", async () => {
    expect((await shop.cli(["explain", "run-nobody"])).exit).toBe(2);
    expect((await shop.cli(["inspect"])).exit).toBe(2);
  });
});
