/** What one can do with a run afterwards: go on with it, look into it and ask why (plan H1, H12). */

import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { shortDigest } from "../../tools/src/files/edit-format.ts";
import { shortId } from "../src/runs.ts";
import { submit } from "../src/work/begin.ts";
import { cutOff, startRun } from "./support/cut-off.ts";
import { twoModels } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const both = async (...all: string[][]) =>
  Promise.all(all.map(async (words) => (await shop.cli(words)).out));
/** Every control sign but the end of a line. */
const CONTROLS = /[^\P{Cc}\n]/u;

/** Nobody else can go on with a run that somebody works on. */
async function isTaken(run_id: string): Promise<void> {
  const early = await shop.cli(["resume", run_id]);
  expect([early.exit, early.err]).toEqual([
    2,
    expect.stringContaining("somebody works on this run"),
  ]);
}

describe("resume", () => {
  it("goes on with a run whose program was killed, and makes no call twice", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Δεν έγινε, το λέω."))]);
    const run_id = await cutOff(shop, "Φτιάξε το x", isTaken);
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

  it("uses a yes that the person gave while nobody worked on the run, and only for that command", async () => {
    const again = [bash("touch y", "c2"), bash("touch x", "c3"), bash("touch x", "c4")];
    await shop.scene([bash("touch x"), ...again, says(text("Έγινε."))]);
    const run_id = await cutOff(shop, "Φτιάξε το x", isTaken);
    const given = await shop.cli(["approve", await shop.questionCode(), "--yes"]);
    expect(given.exit).toBe(0);
    const done = await shop.cli(["resume", run_id]);
    // Nobody sits here, and the yes was for one command, once: the other one and the second time stay refused.
    expect([existsSync(shop.inProject("x")), existsSync(shop.inProject("y"))]).toEqual([
      true,
      false,
    ]);
    expect(done.err).toContain("2 questions of this run had no answer");
    const answers = async () => (await shop.at.system.call("run.review", { run_id })).approvals;
    expect((await answers()).answers.filter(({ used_at }) => used_at !== null)).toHaveLength(1);
    // Nothing goes on waiting for a person when nobody hears the answer any more.
    await expect.poll(async () => (await answers()).questions, { timeout: 5_000 }).toEqual([]);
  });

  it("waits for the few seconds in which the kernel still thinks that the killed program lives", async () => {
    await shop.scene([bash("touch x"), says(text("Συνέχισα."))]);
    const { child, gone } = startRun(shop, "Φτιάξε το x");
    await shop.questionCode();
    child.kill("SIGKILL");
    await gone;
    const done = await shop.cli(["resume", "last"]);
    expect([done.exit, done.err]).toEqual([
      0,
      expect.stringMatching(
        /somebody works on this run, or has just left it.*an old question is closed/s,
      ),
    ]);
    expect(done.out).toContain("Συνέχισα.");
  });

  it("writes down one more decision when the person names another model on the way", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Το άλλαξα."))]);
    const models = ["replay-model", "larger"].map((id) => ({ id, context_window: 128_000 }));
    const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1`, models };
    const file = { default: "replay/replay-model", providers: [provider] };
    shop.models({ ...file, routing: { models: [file.default], prefer: "economy" } });
    const run_id = await cutOff(shop, "Φτιάξε το x", isTaken);
    // What the person prefers for the next tasks is another matter.
    shop.models(file);
    const done = await shop.cli(["resume", run_id, "--model", "replay/larger"]);
    expect([done.exit, done.err]).toEqual([
      0,
      expect.stringContaining("replay/larger: you have chosen it"),
    ]);
    const { items } = await shop.at.system.call("route.list", { run_id });
    const chosen = items.map(({ decision: { step, eligible, selected, preference } }) => [
      step,
      eligible.find(({ route_id }) => route_id === selected)?.model_id,
      preference,
    ]);
    expect(chosen).toEqual([
      [1, "larger", "economy"],
      [0, "replay-model", "economy"],
    ]);
    expect(JSON.stringify(server.player.requests[1])).toContain('"model":"larger"');
    const why = await shop.cli(["explain", run_id]);
    expect(why.out.indexOf("replay/replay-model:")).toBeLessThan(
      why.out.indexOf("replay/larger: you have chosen it"),
    );
  });

  it("goes on with the model and the way that were chosen for it, also when it has not begun yet", async () => {
    const { small, large } = await twoModels(shop, [says(text("Ένα."))], [says(text("Δύο."))]);
    expect((await shop.cli(["run", "Πρώτο;", "--prefer", "economy"])).exit).toBe(0);
    const { system } = shop.at;
    const { runs } = await system.call("run.list", { limit: 1 });
    const { contract } = await system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
    const { items } = await system.call("route.list", { run_id: contract.run_id });
    const [first] = items;
    if (first === undefined) throw new Error("the first run has no decision");
    const { actual: _, ...decision } = first.decision;
    const other = decision.eligible.find(({ route_id }) => route_id !== decision.selected);
    // A program that dies here has written nothing but the decision.
    const run_id = "run-that-has-not-begun";
    const next = { ...decision, run_id, selected: other?.route_id ?? "" };
    await submit(system, { ...contract, run_id, goal: "Δεύτερο;" }, next);
    await new Promise((done) => setTimeout(done, 5_500));
    expect((await shop.cli(["resume", run_id])).exit).toBe(0);
    expect([small, large].map(({ player }) => player.requests.length)).toEqual([1, 1]);
    expect(JSON.stringify(large.player.requests[0])).toContain("Spend little");
  });

  it("does not take a run to a provider that it may not use", async () => {
    await shop.scene([bash("touch x"), says(text("Ναι."))]);
    const run_id = await cutOff(shop, "Φτιάξε το x", isTaken);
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
  it("shows everything that a check has written, because the receipt has only its end", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    // What broke stands first, in red, and after it come more words than a receipt keeps.
    const lines = Array.from({ length: 3_000 }, (_, at) => `γραμμή ${at + 1}\n`);
    const broken = "\u001b[31massert 41 == 42\u001b[0m\r\n\u001b]0;taken\u0007";
    writeFileSync(shop.inProject("written.txt"), broken + lines.join(""));
    const done = await shop.cli([
      "run",
      "Διόρθωσέ το",
      "--check",
      "cat written.txt missing.txt",
      "--check",
      "test -f a.txt",
    ]);
    expect(done.exit, done.screen).toBe(1);
    expect(done.out).not.toContain("assert 41 == 42");
    const [{ run_id } = { run_id: "" }] = (await shop.at.system.call("run.list", { limit: 1 }))
      .runs;
    const way = ["inspect", shortId({ run_id }), "--check", "named-1"];
    // The end of the run, the look at it and the review name the same way, and it works as it is written.
    for (const words of [done.out, ...(await both(["inspect", run_id], ["review", run_id]))])
      expect(words).toContain(`all that it has written: ${BRAND.command} ${way.join(" ")}`);
    const { out, exit } = await shop.cli(way);
    expect(exit).toBe(0);
    expect(out).toMatch(/^✗ named-1: exit 1 after [\d.]+ s\n\nassert 41 == 42\n/);
    expect(out).toContain("\nγραμμή 1\n");
    expect(out).toContain("\nγραμμή 3000\n");
    // It has written on both of its outputs, and the one with the reason is not left out.
    expect(out).toMatch(/\nWhat it has written as errors:\ncat: missing\.txt: .+\n$/);
    // A program that was tested does not write on the terminal of its person.
    expect(out).not.toMatch(CONTROLS);
    const json = (await shop.cli([...way, "--json"])).json() as { output: string };
    expect(json).toMatchObject({ run_id, check_id: "named-1", outcome: "failed", redacted: false });
    expect(json.output).toContain("\u001b[31massert 41 == 42");
    expect(json).toMatchObject({ errors: expect.stringContaining("missing.txt") });

    const silent = await shop.cli(["inspect", run_id, "--check", "named-2"]);
    expect([silent.exit, silent.out]).toEqual([0, expect.stringContaining("kept no output")]);
    const wrong = await shop.cli(["inspect", run_id, "--check", "tests"]);
    expect([wrong.exit, wrong.err]).toEqual([
      2,
      expect.stringContaining("the checks named-1, named-2"),
    ]);
    const twice = await shop.cli([...way, "--turn", "1"]);
    expect([twice.exit, twice.err]).toEqual([2, expect.stringContaining("two questions")]);
  });

  it("name each file that the run wrote, with its size and what became of it, and never one that only the model names", async () => {
    const LONGER = "άλλη γραμμή, πιο μεγάλη\n";
    // The first scene of every project has this file.
    const digest = shortDigest(createHash("sha256").update("ένα\n").digest("hex"));
    await shop.scene([
      writes("νέο.md", "μια γραμμή\n"),
      calls(call("c2", "read"), args({ path: "a.txt" })),
      calls(call("c3", "write"), args({ path: "a.txt", text: LONGER, digest })),
      writes("σβήνει.txt", "λίγο\n", "c4"),
      bash("rm σβήνει.txt; printf 12345 > by-command.txt", "c5"),
      says(text("Έγραψα το νέο.md και το ποτέ.md.")),
    ]);
    const words = ["run", "Γράψε", "-m", "accept-edits"];
    const done = await shop.cli(words, {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    expect(done.exit).toBe(0);
    const { files } = (await shop.cli(["inspect", "last", "--json"])).json() as { files: unknown };
    const [bytes, changed] = ["μια γραμμή\n", LONGER].map((one) => Buffer.byteLength(one));
    // A command says nothing about the files that it writes, and the words of the model are no record.
    expect(files).toEqual([
      { path: "νέο.md", how: "made", bytes },
      { path: "a.txt", how: "changed", bytes: changed },
      { path: "σβήνει.txt", how: "made", bytes: null },
    ]);
    const { out } = await shop.cli(["inspect", "last"]);
    expect(out).toMatch(
      new RegExp(`Files that it wrote\\n  νέο\\.md +new, ${bytes} bytes\\n`, "u"),
    );
    expect(out).toMatch(new RegExp(`\\n  a\\.txt +changed, ${changed} bytes\\n`, "u"));
    expect(out).toMatch(/\n {2}σβήνει\.txt +new, and not there any more/u);
    expect(out).not.toContain("by-command.txt  ");
  });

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
      "replay/replay-model: you have chosen it",
      "the task was seen as: feature, in Greek, balanced",
      "the first request was expected to have",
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
    expect(second.err).toMatch(
      /^· replay\/replay-model: this conversation began with it\. At most .*\n$/,
    );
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

describe("fork", () => {
  it("goes another way from an earlier turn, with new grants, and names what it cannot bring back", async () => {
    await shop.scene([
      writes("β.txt", "δύο\n"),
      writes("γ.txt", "τρία\n", "c2"),
      says(text("Έγραψα δύο αρχεία.")),
    ]);
    const first = await shop.cli(["run", "Γράψε δύο αρχεία", "-m", "accept-edits", "--json"]);
    expect(first.exit).toBe(0);
    const made = await shop.cli(["fork", "last", "--turn", "1", "--json"]);
    expect(made.exit).toBe(0);
    const fork = made.json() as { session_id: string; is_partial: boolean; gaps: unknown[] };
    expect(fork.is_partial).toBe(true);
    // One file had changes then, and two have them now: the numbers are the values of the gap.
    expect(fork.gaps).toEqual([{ code: "files_moved", was: 1, now: 2 }]);

    const server = await shop.modelSays([writes("δ.txt", "τέσσερα\n"), says(text("Αλλιώς."))]);
    const words = ["run", "Κάνε το αλλιώς", "--session", fork.session_id, "-m", "worktree"];
    const other = await shop.cli([...words, "--json"]);
    expect(other.exit).toBe(0);
    expect(other.err).toContain("2 changed files are in no commit");
    const sent = JSON.stringify(server.player.requests[0]);
    expect(sent).toContain("β.txt");
    expect(sent).not.toContain("γ.txt");
    expect(sent).not.toContain("Έγραψα δύο αρχεία.");
    // It works in a copy, and the first conversation has nothing of it.
    expect(existsSync(shop.inProject("δ.txt"))).toBe(false);
    const runs = (await shop.at.system.call("run.list", { limit: 2 })).runs;
    expect(new Set(runs.map(({ session_id }) => session_id)).size).toBe(2);
    expect((await shop.cli(["inspect", "last"])).out).toContain("forked after turn 1");

    const inWork = await shop.modelSays([says(text("Πάλι."))]);
    const again = (await shop.cli(["fork", "last", "--json"])).json() as { session_id: string };
    const deeper = await shop.cli(["run", "Και πάλι", "--session", again.session_id]);
    expect([deeper.exit, inWork.player.requests.length]).toEqual([0, 1]);
    // The copy of the fork lies beside the project and not inside another copy.
    expect(deeper.err).toMatch(new RegExp(`works in .+έργο \\d+-${BRAND.command}/[0-9a-f]+ on`));
    expect(deeper.err).not.toMatch(new RegExp(`-${BRAND.command}/.+-${BRAND.command}/`));
  });

  it("refuses a turn that is not there and a run without one", async () => {
    await shop.scene([says(text("Ναι."))]);
    await shop.cli(["run", "Τι κάνει;"]);
    const done = await shop.cli(["fork", "last", "--turn", "7"]);
    expect([done.exit, done.err]).toEqual([2, expect.stringContaining("the turns 1 to 1")]);
    await closeReplays();
    await shop.cli(["run", "Τι κάνει;", "--json"]);
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 500 });
    expect((await shop.cli(["fork", "nobody"])).exit).toBe(2);
    const after = await shop.at.system.call("ledger.session_list", { limit: 500 });
    expect(after.sessions).toHaveLength(sessions.length);
  });
});
