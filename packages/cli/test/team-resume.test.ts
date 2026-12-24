/** A task of several agents goes on after its program was killed (plan §8.3, H4): from the board in its record, and nothing is done twice. */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { at, flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { many, twoModels } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "planned", "parallel", "scripted");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits"];
/** No rule allows this one, so it waits for the person until its program is gone. */
const asks = bash("touch never", "q1");
const done = (words: string) => says(text(words));
const branch = () =>
  shop
    .git("branch", "--format=%(refname:short)")
    .split("\n")
    .find((name) => name !== "main" && name !== "") ?? "";

/** Waits until the board of the task has this. */
const has = (change: string, key: string) => async (runId: string) => {
  for (;;) {
    const { events } = await shop.at.system.call("run.events", { run_id: runId, after_seq: 0 });
    const found = events.some(({ payload }) => {
      const { change: name, card, key: step } = payload as Record<string, unknown>;
      return name === change && (card === key || step === key);
    });
    if (found) return;
    await new Promise((next) => setTimeout(next, 50));
  }
};

describe("a task in parts whose program was killed", () => {
  it("goes on with the part that was open, in its conversation, and keeps the one that was taken", async () => {
    await shop.scene([
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-1", done("Ένα.")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-2", asks),
    ]);
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    const lead = await cutOff(shop, "Δύο φάκελοι", has("accept", "part-1"), [...EDITS, ...parts]);
    const before = await runsIn(shop);
    const server = await shop.modelSays([partOf("part-2", done("Δύο."))]);
    const ran = await shop.cli(["resume", "last"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("an old question is closed with a no");
    // One request for the part that was open, and none for the other one.
    expect(server.player.requests).toHaveLength(1);
    expect(server.player.requests[0]?.matched).toBe(true);
    const after = await runsIn(shop);
    expect(after.map(({ run_id }) => run_id)).toEqual(before.map(({ run_id }) => run_id));
    expect(after.map(({ state }) => state)).toEqual(Array(3).fill("succeeded"));
    expect(shop.git("show", `${branch()}:one/x.txt`)).toBe("1\n");
    expect(shop.git("show", `${branch()}:two/x.txt`)).toBe("2\n");
    expect(shop.git("rev-list", "--count", `main..${branch()}`).trim()).toBe("2");
    const explained = flat(await shop.cli(["explain", lead]));
    expect(explained).toContain("2 agents");
    // The receipt has the use of both programs.
    const { receipt } = await shop.at.system.call("run.receipt", { run_id: lead });
    expect(receipt?.terminal_state).toBe("succeeded");
  });
});

describe("a task whose program was killed while a check ran", () => {
  const yes = { isTerminal: true, replies: many(["Allow this once?", "y"] as const, 9) };

  it("goes on, and the check runs again", async () => {
    await shop.scene([
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-1", done("Ένα.")),
      partOf("part-2", done("Δύο.")),
    ]);
    /** Says yes to the check, and waits until it is on its way. */
    const checking = async (runId: string) => {
      const said = await shop.cli(["approve", await shop.questionCode()], yes);
      expect(said.exit, flat(said)).toBe(0);
      for (;;) {
        const { effects } = await shop.at.system.call("run.review", { run_id: runId });
        if (effects.some(({ state }) => state === "dispatched")) return;
        await new Promise((next) => setTimeout(next, 20));
      }
    };
    // What is ignored stays in the stage, so only the first check is slow.
    writeFileSync(shop.inProject(".gitignore"), "built.log\n");
    shop.git("add", ".gitignore");
    shop.git("commit", "--quiet", "-m", "rules");
    const parts = ["--part", "one: write one/x.txt", "--part", "two: look at two"];
    // No rule knows this command, so it may change something, and nobody can say how far it came.
    const slow = "test -f built.log || { touch built.log; sleep 30; }; test -f one/x.txt";
    const check = ["--check", slow];
    await cutOff(shop, "Δύο φάκελοι", checking, [...EDITS, ...parts, ...check]);
    const ran = await shop.cli(["resume", "last"], yes);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("part-1 is done, and its work is taken");
    expect((await runsIn(shop)).slice(-3).map(({ state }) => state)).toEqual(many("succeeded", 3));
  });
});

describe("a planner and an executor whose program was killed", () => {
  it("do not plan again: the work goes on with the plan of before", async () => {
    const { large } = await twoModels(
      shop,
      [writes("α.txt", "σωστό\n"), asks, done("Έγραψα τη λέξη.")],
      [done("Γράψε τη λέξη."), done('{"verdict": "good", "findings": []}')],
    );
    const words = [...EDITS, "--plan-first", "--check", "grep -q σωστό α.txt"];
    await cutOff(shop, "Γράψε σωστό στο α.txt", async () => undefined, words);
    expect(large.player.requests).toHaveLength(1);
    const ran = await shop.cli(["resume", "last"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(large.player.requests).toHaveLength(2);
    expect(flat(ran)).toContain("Έγραψα τη λέξη.");
    const agents = (await runsIn(shop)).slice(-3);
    expect(agents.map(({ state }) => state)).toEqual(Array(3).fill("succeeded"));
  });
});

describe("a script whose program was killed", () => {
  it("runs again from its first line, and what it has got already it gets at once", async () => {
    await shop.scene([
      at("nothing changed", done("α")),
      at("nothing changed", writes("α.txt", "α\n", "w1")),
      at("α.txt", asks),
    ]);
    writeFileSync(
      shop.inProject("lead.js"),
      `const name = await tools.agent("Ποιο γράμμα;");
       const done = await tools.agent({ task: "Γράψε το " + name.text, scope: [name.text + ".txt"] });
       return name.text + ": " + done.text;`,
    );
    const words = [...EDITS, "--script", "lead.js"];
    await cutOff(shop, "Ό,τι λέει το σενάριο", async () => undefined, words);
    // The script of the record counts, and not the one that is there now.
    writeFileSync(shop.inProject("lead.js"), 'throw new Error("άλλο σενάριο")');
    const server = await shop.modelSays([at("α.txt", done("το έγραψα"))]);
    const ran = await shop.cli(["resume", "last"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(server.player.requests).toHaveLength(1);
    expect(flat(ran)).toContain("α: το έγραψα");
    expect(shop.git("show", `${branch()}:α.txt`)).toBe("α\n");
  });
});
