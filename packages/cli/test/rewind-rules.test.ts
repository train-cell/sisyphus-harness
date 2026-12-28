/** The rules of the files of the harness (plan 7.6 "File snapshots"), through the program: what a rewind brings back and what it keeps,
 * and what a command costs. The real kernel and sandbox; the replay server stands in for the model. */

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eventsOf } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The ID of a run that the program has just made, from its answer as JSON. */
const runIdOf = (done: { json(): unknown }): string => (done.json() as { run_id: string }).run_id;

describe("the rules of the files", () => {
  it("a change of the person between two changes of the harness stays, and is named", async () => {
    await shop.scene([bash("printf b0 > x.txt", "c1"), says(text("Το έγραψα."))]);
    const first = await shop.cli(
      ["run", "Γράψε το x", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(first.exit).toBe(0);
    writeFileSync(shop.inProject("x.txt"), "p");
    await shop.modelSays([bash("printf a2 > x.txt", "c2"), says(text("Το ξανάγραψα."))]);
    const second = await shop.cli(
      ["run", "Ξανά", "--continue", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(second.exit).toBe(0);

    const back = await shop.cli(["rewind", runIdOf(first), "--yes", "--json"]);
    expect(back.exit).toBe(0);
    const done = back.json() as { kept: { path: string }[]; removed: string[] };
    expect(done.kept.map((note) => note.path)).toEqual(["x.txt"]);
    expect(done.removed).toEqual([]);
    expect(readFileSync(shop.inProject("x.txt"), "utf8")).toBe("a2");
  });

  it("an edit of the person before the first change of the harness is the state that comes back", async () => {
    await shop.scene([bash("printf a1 > y.txt", "c1"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("y.txt"), "p0");
    const made = await shop.cli(
      ["run", "Άλλαξε το y", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(made.exit).toBe(0);
    expect((await shop.cli(["rewind", runIdOf(made), "--yes"])).exit).toBe(0);
    expect(readFileSync(shop.inProject("y.txt"), "utf8")).toBe("p0");
  });

  it("a file that nobody can read, and that the call does not name, does not stop the call", async () => {
    await shop.scene([writesNew("n.txt", "νέο\n"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("secret.txt"), "TOPSECRET");
    chmodSync(shop.inProject("secret.txt"), 0o000);
    try {
      const made = await shop.cli(["run", "Γράψε το n", "-m", "accept-edits"], atTerminal());
      expect(made.exit).toBe(0);
      expect(readFileSync(shop.inProject("n.txt"), "utf8")).toBe("νέο\n");
    } finally {
      chmodSync(shop.inProject("secret.txt"), 0o644);
    }
  });

  it("what git ignores is not taken: a rewind does not touch the build output", async () => {
    await shop.scene([
      bash("mkdir -p target && printf out > target/out.bin && printf a > n.txt", "c1"),
      says(text("Έγινε.")),
    ]);
    writeFileSync(shop.inProject(".gitignore"), "target/\n");
    const made = await shop.cli(
      ["run", "Έφτιαξε τα", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(made.exit).toBe(0);
    const back = await shop.cli(["rewind", runIdOf(made), "--yes", "--json"]);
    expect((back.json() as { removed: string[] }).removed).toEqual(["n.txt"]);
    expect(readFileSync(shop.inProject("target/out.bin"), "utf8")).toBe("out");
  });

  it("a file that git ignores comes back when a command has named it, because nobody else has it", async () => {
    await shop.scene([
      bash("echo x > over.local", "c1"),
      bash("mv away.local moved.txt", "c2"),
      bash("sh by.sh", "c3"),
      says(text("Έγινε.")),
    ]);
    writeFileSync(shop.inProject(".gitignore"), "*.local\ntarget/\n");
    const names = ["over.local", "away.local", "script.local"];
    for (const name of names) writeFileSync(shop.inProject(name), "δικό μου\n");
    writeFileSync(shop.inProject("by.sh"), "echo x > script.local\n");
    const yes = ["Allow this once?", "y"] as const;
    const made = await shop.cli(["run", "Άλλαξέ τα", "-m", "accept-edits", "--json"], {
      isTerminal: true,
      replies: [yes, yes],
    });
    expect(made.exit, made.screen).toBe(0);
    expect(readFileSync(shop.inProject("over.local"), "utf8")).toBe("x\n");
    const back = await shop.cli(["rewind", runIdOf(made), "--yes", "--json"]);
    const { restored, removed } = back.json() as { restored: string[]; removed: string[] };
    expect([restored.sort(), removed]).toEqual([["away.local", "over.local"], ["moved.txt"]]);
    const now = names.map((name) => readFileSync(shop.inProject(name), "utf8"));
    // What a script opens by itself nobody has named. The guide says so.
    expect(now).toEqual(["δικό μου\n", "δικό μου\n", "x\n"]);
  });

  it("keeps no store of its own, and no content of a file that the harness did not change", async () => {
    await shop.scene([bash("printf a > n.txt", "c1"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("keep.txt"), "TOPSECRET-VALUE");
    const made = await shop.cli(
      ["run", "Γράψε το n", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(made.exit).toBe(0);
    expect(existsSync(join(shop.at.home, "snapshots"))).toBe(false);
    const found = grepOut(shop.at.home, "TOPSECRET-VALUE");
    expect(found).toEqual([]);
  });

  it("a file that a command makes unreadable does not replace the answer of the command", async () => {
    const server = await shop.scene([
      bash("printf hidden > h.txt && chmod 000 h.txt && echo h-answer-7", "c1"),
      says(text("Εντάξει.")),
    ]);
    try {
      const made = await shop.cli(["run", "Κρύψε το h", "-m", "accept-edits"], atTerminal());
      expect(made.exit).toBe(0);
      expect(JSON.stringify(server.player.requests)).toContain("h-answer-7");
    } finally {
      chmodSync(shop.inProject("h.txt"), 0o644);
    }
  });

  it("more than 200 changes are kept in several events, and all of them come back", async () => {
    await shop.scene([
      bash("for i in $(seq 1 250); do printf x > f$i.txt; done", "c1"),
      says(text("Έγινε.")),
    ]);
    const made = await shop.cli(
      ["run", "Γράψε 250 αρχεία", "-m", "accept-edits", "--json"],
      atTerminal(),
    );
    expect(made.exit).toBe(0);
    const runId = runIdOf(made);
    const events = await eventsOf(shop.at.system, runId);
    const ends = events.filter(
      (event) => (event.payload as { phase?: string }).phase === "files_end",
    );
    expect(ends.length).toBeGreaterThanOrEqual(2);
    const back = await shop.cli(["rewind", runId, "--yes", "--json"]);
    expect((back.json() as { removed: string[] }).removed).toHaveLength(250);
  });
});

/** A new file by the model, through the write tool. */
const writesNew = (path: string, content: string) =>
  calls(call("c1", "write"), args({ path, text: content }));

/** Every file under the folder that holds the word: nothing is found when the word is not kept. */
function grepOut(folder: string, word: string): string[] {
  try {
    return execFileSync("grep", ["-rl", word, folder], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  } catch {
    return []; // intentionally ignored: grep exits 1 when nothing has the word
  }
}
