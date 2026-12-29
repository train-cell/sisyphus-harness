/** A red test is no success, in no mode (plan §4.13 "Success needs proof", H1, H12; D219). Real runs with the tests of a project. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

interface Ended {
  readonly terminal_state: string;
  readonly state_reason?: string;
  readonly checks: readonly { readonly check_id: string; readonly outcome: string }[];
}

/** A project whose tests end like this, and a model that writes one file and calls itself done. */
async function project(tests: "true" | "false", ...turns: Parameters<Workshop["scene"]>[0]) {
  await shop.scene([...turns, ...Array(4).fill(says(text("Όλα τα τεστ περνούν!")))]);
  writeFileSync(shop.inProject("Makefile"), `test:\n\t${tests}\n`);
  // A copy of the project has what stands in its last commit.
  shop.git("add", "Makefile");
  shop.git("commit", "--quiet", "-m", "tests");
}
const yes = ["Allow this once?", "y"] as const;
const no = ["Allow this once?", "n"] as const;

describe("a run without --mode", () => {
  it("has failed when the tests of the project are red after its change", async () => {
    await project("false", writes("b.txt", "δύο\n"));
    const replies = Array(8).fill(yes);
    const ran = await shop.cli(["run", "Γράψε το b.txt"], { isTerminal: true, replies });
    expect(ran.exit, ran.err).toBe(1);
    expect(ran.out).toContain("✗ tests: exit 2");
    expect(ran.out).not.toContain("succeeded");
    const { out } = await shop.cli(["history"]);
    expect(out).toContain("✗ failed");
    expect(out).not.toContain("succeeded");
  });

  it("says after a red test how the work goes on, and what gives the model a red test by itself", async () => {
    await project("false", writes("b.txt", "δύο\n"));
    const around = { isTerminal: true, replies: Array(8).fill(yes) };
    const red = await shop.cli(["run", "Γράψε το b.txt"], around);
    const said = red.out.replace(/\s+/g, " ");
    expect(said).toContain("✗ failed: check failed");
    expect(said).toContain(`run --continue "repair what the check found"`);
    expect(said).toContain("flags set runtime.check_repair NUMBER");
    // The words that it names do what it says of them.
    const repairs = bash(String.raw`printf 'test:\n\ttrue\n' > Makefile`);
    const green = {
      terminal_state: "succeeded",
      checks: [{ check_id: "tests", outcome: "passed" }],
    };
    await shop.modelSays([repairs, says(text("Έτοιμο."))]);
    const words = ["repair what the check found", "--json"];
    const goneOn = await shop.cli(["run", "--continue", ...words], around);
    expect(goneOn.json(), goneOn.err).toMatchObject(green);

    await project("false");
    expect((await shop.cli(["flags", "set", "runtime.check_repair", "1"])).exit).toBe(0);
    try {
      const done = says(text("Έτοιμο."));
      await shop.modelSays([writes("b.txt", "δύο\n"), done, repairs, done]);
      const byItself = await shop.cli(["run", "Γράψε το b.txt", "--json"], around);
      expect(byItself.json(), byItself.err).toMatchObject(green);
    } finally {
      await shop.cli(["flags", "set", "runtime.check_repair", "0"]);
    }
  });

  it("has succeeded when they are green, and when it has changed nothing", async () => {
    await project("true", writes("b.txt", "δύο\n"));
    const replies = Array(8).fill(yes);
    const green = await shop.cli(["run", "Γράψε το b.txt"], { isTerminal: true, replies });
    expect(green.exit, green.err).toBe(0);
    expect(green.out).toContain("✓ tests: exit 0");
    await project("false");
    const asked = await shop.cli(["run", "Τι κάνει αυτό;", "--json"]);
    expect(asked.exit, asked.err).toBe(0);
    expect(asked.json()).toMatchObject({
      terminal_state: "succeeded",
      checks: [{ check_id: "tests", outcome: "skipped" }],
    });
  });

  it("takes what the person has changed for no work of its own", async () => {
    await project("false");
    writeFileSync(shop.inProject("mine.txt"), "δικό μου\n");
    const asked = await shop.cli(["run", "Τι κάνει αυτό;"]);
    expect(asked.exit, asked.err).toBe(0);
    expect(asked.out).toContain("tests: The run has changed nothing.");
    // The same file, written again by the run: the project has as many changed files as before.
    await project("false", bash("echo άλλο > mine.txt"));
    writeFileSync(shop.inProject("mine.txt"), "δικό μου\n");
    const around = { isTerminal: true, replies: Array(8).fill(yes) };
    const ran = await shop.cli(["run", "Άλλαξε το mine.txt"], around);
    expect(ran.exit, ran.err).toBe(1);
    expect(ran.out).toContain("✗ tests: exit 2");
  });

  it("has not succeeded when the person does not let the tests run after its change", async () => {
    await project("true", writes("b.txt", "δύο\n"));
    const ran = await shop.cli(["run", "Γράψε το b.txt"], { isTerminal: true, replies: [yes, no] });
    expect(ran.exit, ran.err).toBe(1);
    expect(ran.out).toContain("✗ failed: check missing");
  });

  it("ends with 3 when nobody was there for its question and nothing is measured", async () => {
    await project("true", writes("b.txt", "δύο\n"));
    const ran = await shop.cli(["run", "Γράψε το b.txt", "--json"]);
    const { checks } = ran.json() as Ended;
    expect(checks.map(({ outcome }) => outcome)).toEqual(["skipped"]);
    expect(ran.err).toContain("one question of this run had no answer");
    expect(ran.exit).toBe(3);
  });

  it("is called undone in every place that says how it ended, and not a success", async () => {
    await project("true", writes("b.txt", "δύο\n"));
    const ran = await shop.cli(["run", "Γράψε μόνο δύο"]);
    expect(ran.exit, ran.err).toBe(3);
    expect(ran.out).toContain("? not done: a question had no answer");
    expect(ran.out).not.toMatch(/succeeded|✓/u);
    const { runs } = (await shop.cli(["history", "--json"])).json() as {
      runs: { run_id: string; state: string; state_reason: string | null }[];
    };
    // The receipt keeps its state, because no check has failed, and says beside it what is missing.
    expect(runs[0]).toMatchObject({ state: "succeeded", state_reason: "answer_missing" });
    const list = await shop.cli(["history"]);
    expect(list.out).toMatch(/\? not done: no answer +Γράψε μόνο δύο/u);
    const sessions = await shop.cli(["sessions"]);
    expect(sessions.out).toMatch(/\? not done: no answer [^\n]*\n +Γράψε μόνο δύο/u);
    const id = runs[0]?.run_id ?? "";
    // Whoever asks for the end of this run later gets the same number.
    expect((await shop.cli(["watch", id])).exit).toBe(3);
  });

  it("says it in its receipt for a program", async () => {
    await project("true", writes("b.txt", "δύο\n"));
    const ran = await shop.cli(["run", "Γράψε το b.txt", "--json"]);
    expect(ran.json()).toMatchObject({
      ...{ terminal_state: "succeeded", state_reason: "answer_missing" },
    });
    expect(ran.exit).toBe(3);
  });

  it("ends with 0 when it was only asked something, or when a check of the person has passed", async () => {
    await project("true", bash("date -u"));
    const asked = await shop.cli(["run", "Τι λέει το a.txt;"]);
    expect(asked.err).toContain("one question of this run had no answer");
    expect(asked.exit).toBe(0);
    expect(asked.out).toContain("✓ succeeded");
    await project("true", writes("b.txt", "δύο\n"));
    const ran = await shop.cli(["run", "Γράψε το b.txt", "--check", "true"]);
    expect(ran.exit, ran.err).toBe(0);
  });

  it("is no undone task when it has changed something and only another step had no answer", async () => {
    await project("true", writes("b.txt", "δύο\n"), bash("date -u"));
    // A project without a check: nothing measures the change, and it is there all the same.
    shop.git("rm", "--quiet", "Makefile");
    shop.git("commit", "--quiet", "-m", "no tests");
    const ran = await shop.cli(["run", "Γράψε το b.txt", "--mode", "accept-edits"]);
    expect(ran.err).toContain("one question of this run had no answer");
    expect(ran.exit, ran.err).toBe(0);
    expect(ran.out).not.toContain("not done");
  });
});

describe("a run that goes on after its program was gone", () => {
  it("has failed over red tests also when its change is in a commit by then", async () => {
    await project("false", writes("b.txt", "δύο\n"), bash("date -u", "c2"));
    const around = { isTerminal: true, replies: Array(8).fill(yes) };
    const commit = async () => {
      // It asks about its second step, so the file is written. Without one there would be nothing for a commit.
      shop.git("add", "--all");
      shop.git("commit", "--quiet", "-m", "two");
    };
    const mode = ["--mode", "accept-edits"];
    // It was only asked something, so its tests count for nothing but what it has changed.
    const runId = await cutOff(shop, "Τι κάνει αυτό;", commit, mode);
    await shop.modelSays(Array(4).fill(says(text("Έγινε."))));
    const ran = await shop.cli(["resume", runId], around);
    expect(ran.exit, ran.err).toBe(1);
    expect(ran.out).toContain("✗ tests: exit 2");
  });
});

describe("a question in a mode that may change files", () => {
  const checksOf = (ran: { json: () => unknown }) => (ran.json() as Ended).checks;

  it("has succeeded although the tests were red before, when it has changed nothing", async () => {
    for (const mode of ["worktree", "accept-edits"]) {
      await project("false");
      const asked = await shop.cli(["run", "Τι κάνει αυτό;", "--mode", mode, "--json"]);
      expect(asked.exit, asked.err).toBe(0);
      expect(checksOf(asked)).toMatchObject([{ check_id: "tests", outcome: "skipped" }]);
    }
  });

  it("has failed over the same tests when it has changed something all the same", async () => {
    await project("false", writes("b.txt", "δύο\n"));
    const around = { isTerminal: true, replies: Array(8).fill(yes) };
    const ran = await shop.cli(["run", "Τι κάνει αυτό;", "--mode", "accept-edits"], around);
    expect(ran.exit, ran.err).toBe(1);
    expect(ran.out).toContain("✗ tests: exit 2");
  });

  it.each(["Γιατί κοκκινίζει το τεστ; Διόρθωσέ το.", "Why is the test red? Fix it."])(
    "is none when an order stands behind it, so red tests are no success: %s",
    async (goal) => {
      await project("false");
      const around = { isTerminal: true, replies: Array(8).fill(yes) };
      const ran = await shop.cli(["run", goal, "--mode", "accept-edits"], around);
      expect(ran.exit, ran.err).toBe(1);
      expect(ran.out).toContain("✗ tests: exit 2");
    },
  );

  it("decides anew with each task of a conversation", async () => {
    await project("false");
    const mode = ["--mode", "accept-edits"];
    const first = await shop.cli(["run", "Τι κάνει αυτό;", ...mode, "--json"]);
    expect(first.exit, first.err).toBe(0);
    // The next task is there to change something, and it changes nothing: its tests have to pass.
    const around = { isTerminal: true, replies: Array(8).fill(yes) };
    const next = await shop.cli(["run", "--continue", "Διόρθωσε το τεστ", ...mode], around);
    expect(next.exit, next.err).toBe(1);
    const last = await shop.cli(["run", "--continue", "Τι έκανες;", ...mode, "--json"]);
    expect(last.exit, last.err).toBe(0);
    expect(checksOf(last)).toMatchObject([{ check_id: "tests", outcome: "skipped" }]);
  });
});
