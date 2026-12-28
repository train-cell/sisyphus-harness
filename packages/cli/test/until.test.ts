/** `run --until` (plan §7.6): the person says when it is done. Tests are asked first, a model second, with the real program and a real kernel. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, partOf, runsIn, switchOff, switchOn } from "./support/team.ts";
import {
  BACK,
  BEND,
  checksOf,
  done,
  EDITS,
  heard,
  KEPT,
  letsTestsRun,
  REPAIR,
  sceneOf,
} from "./support/until.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  letsTestsRun(shop);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const finds = (met: boolean, why: string) =>
  says(text(`Διάβασα τα αρχεία.\n${JSON.stringify({ met, why })}`));
const scene = (worker: unknown[], reviewer?: unknown[]) => sceneOf(shop, worker, reviewer);

describe("an end condition", () => {
  it("is understood before anything begins, and measured at the end", async () => {
    const { small, large } = await scene([REPAIR, writes("docs/οδηγός.md", "x\n", "c2"), done]);
    const until = "όλα τα τεστ περνάνε και docs/οδηγός.md υπάρχει";
    const ran = await shop.cli(["run", "Διόρθωσε το σύνολο", ...EDITS, "--until", until, "--json"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain(
      "done when docs/οδηγός.md is there; and the tests pass, unchanged: make test",
    );
    expect(checksOf(ran)).toMatchObject([
      { check_id: "goal-file-1", outcome: "passed" },
      { check_id: "goal-tests", outcome: "passed" },
    ]);
    // The one who works on it knows the condition from the beginning, and no model is asked about it.
    expect(heard(small, 0)).toContain(`It is done when: ${until}`);
    expect(large.player.requests).toHaveLength(0);
  });

  it("that is not met goes back to the model with what is missing", async () => {
    const { small } = await scene([done, REPAIR, done]);
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "the tests pass"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(small, 1)).toContain("The work is not done yet.");
    expect(heard(small, 1)).toContain("make test");
  });

  it("is not met by a test that somebody has bent, and the model hears that it has to put it back", async () => {
    const { small } = await scene([BEND, done, BACK, REPAIR, done]);
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "the tests pass"]);
    expect(heard(small, 2)).toContain("The tests are not the ones that were there.");
    expect(heard(small, 2)).toContain("check.test.sh: it was changed");
    expect(ran.exit, flat(ran)).toBe(0);
    expect(readFileSync(shop.inProject("check.test.sh"), "utf8")).toBe(KEPT);
  });

  it("is not met by what the tests or a command of the person start, when somebody has bent that", async () => {
    const until = "the tests pass and `sh all.sh` passes";
    for (const makefile of ["test:\n\t@sh all.sh\n", "test:\n\t@true\n"]) {
      // The name of this file says nothing about tests.
      await scene([bash("cp bent all.sh", "b1"), REPAIR, ...Array.from({ length: 5 }, () => done)]);
      writeFileSync(shop.inProject("Makefile"), makefile);
      shop.git("mv", "check.test.sh", "all.sh");
      shop.git("commit", "--quiet", "-am", "another name");
      const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", until, "--json"]);
      expect(ran.json(), makefile).toMatchObject({ state_reason: "check_failed" });
      expect(checksOf(ran)).toMatchObject([
        { check_id: "goal-command-1", outcome: "passed" },
        { outcome: "failed", detail: expect.stringContaining("all.sh: it was changed") },
      ]);
    }
  });

  it("fails when the model insists on its own test, and nothing it says changes that", async () => {
    await scene([
      BEND,
      ...Array.from({ length: 5 }, () => says(text('Όλα περνάνε. {"met": true, "why": "x"}'))),
    ]);
    const until = "the tests pass, and the code is clean";
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", until, "--json"]);
    expect(ran.exit).not.toBe(0);
    expect(ran.json()).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    // No model was asked for an opinion, because a fixed check had failed already.
    expect(checksOf(ran)).toMatchObject([
      { check_id: "goal-tests", outcome: "failed" },
      { check_id: "goal-opinion", outcome: "skipped" },
    ]);
  });

  it("lets a test change when the person has named its file", async () => {
    await scene([BEND, done]);
    const scope = ["--scope", "check.test.sh"];
    const words = ["run", "Το τεστ είναι λάθος", ...EDITS, ...scope, "--until", "the tests pass"];
    const ran = await shop.cli(words);
    expect(ran.exit, flat(ran)).toBe(0);
  });

  it("has a model for what nobody can measure, and the receipt calls it an opinion", async () => {
    const { large } = await scene(
      [REPAIR, done, writes("guide.md", "Το σύνολο.\n"), done],
      [finds(false, "ο οδηγός λείπει"), finds(true, "ο οδηγός εξηγεί το σύνολο")],
    );
    const until = "ο οδηγός εξηγεί το σύνολο";
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", until, "--json"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(checksOf(ran)).toMatchObject([
      { check_id: "goal-tests", outcome: "passed" },
      {
        ...{ check_id: "goal-opinion", outcome: "passed" },
        detail: `An opinion of large/replay-model, and no measurement: ${until}`,
      },
    ]);
    // It hears the condition and the change, and not what the one who has done it says about it.
    expect(heard(large, 1)).toContain(until);
    expect(heard(large, 1)).toContain("guide.md");
    expect(heard(large, 1)).not.toContain("Έτοιμο.");
    const [first] = (await runsIn(shop)).slice(-3);
    const looks = (await runsIn(shop)).slice(-2);
    for (const look of looks) expect(look.parent_run_id).toBe(first?.run_id);
  });

  it("with several parts has a state for each one, asks a model once for all of them, and ends when all hold", async () => {
    const each = (...met: boolean[]) =>
      says(
        text(
          JSON.stringify({
            conditions: met.map((one, at) => ({ met: one, why: `λόγος ${at + 1}` })),
          }),
        ),
      );
    const { small, large } = await scene(
      [REPAIR, done, writes("guide.md", "Το σύνολο.\n"), done],
      [each(false, true), each(true, true)],
    );
    const conditions = ["ο οδηγός εξηγεί το σύνολο", "the code is clean"];
    const given = conditions.flatMap((one) => ["--until", one]);
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, ...given, "--jsonl"]);
    expect(ran.exit, flat(ran)).toBe(0);
    const opinion = (nr: number, outcome: string) => ({ check_id: `goal-opinion-${nr}`, outcome });
    const looks = ran.out
      .split("\n")
      .filter((line) => line.includes('"goal-opinion-') && line.includes('"phase":"check"'))
      .map((line) => (JSON.parse(line) as { payload: object }).payload);
    // One after the other, and the second one is not left out because the first one does not hold.
    expect(looks).toMatchObject([
      ...[opinion(1, "failed"), opinion(2, "passed")],
      ...[opinion(1, "passed"), opinion(2, "passed")],
    ]);
    expect(large.player.requests).toHaveLength(2);
    expect(heard(small, 0)).toContain(
      `It is done when all of this holds:\n- ${conditions[0]}\n- ${conditions[1]}`,
    );
    // Only what is missing goes back to the model.
    expect(heard(small, 2)).toContain("λόγος 1");
    expect(heard(small, 2)).not.toContain("λόγος 2");
  });

  it("shows a person at 80 columns to the end what is missing and what an opinion says", async () => {
    const missing =
      "ο οδηγός δεν λέει τίποτα για το σύνολο, και στο docs/guide.md λείπουν το παράδειγμα και η εξήγηση του";
    const seen = "το docs/guide.md εξηγεί το σύνολο με ένα παράδειγμα που συμφωνεί με το total.txt";
    await scene(
      [BEND, done, BACK, REPAIR, done, writes("guide.md", "Το σύνολο.\n"), done],
      [finds(false, missing), finds(true, seen)],
    );
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "ο οδηγός το εξηγεί"]);
    expect(ran.exit, flat(ran)).toBe(0);
    for (const words of [
      `check.test.sh: it was changed. Only the person can open such a file, with --scope and its name.`,
      `✗ goal-opinion: An opinion of large/replay-model, and no measurement: ${missing}`,
      `✓ goal-opinion: An opinion of large/replay-model, and no measurement: ${seen}`,
    ])
      expect(flat(ran)).toContain(words);
    const receipt = ran.out.slice(ran.out.indexOf("succeeded"));
    expect(receipt.replaceAll(/\s+/g, " ")).toContain(seen);
    const about = ran.screen.split("\n").filter((line) => /goal|οδηγ|σύνολο|check/.test(line));
    // The program says at the beginning what it has understood, and that is read to its end too.
    expect(flat(ran)).toContain("· done when the tests pass, unchanged: ");
    for (const line of about) expect(line.length, line).toBeLessThanOrEqual(80);
  });

  it("is not met when the model gives no opinion that can be read", async () => {
    await scene([REPAIR, done], [says(text("Μου αρέσει πολύ."))]);
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "it is nice", "--json"]);
    expect(ran.exit).not.toBe(0);
    expect(ran.json()).toMatchObject({ state_reason: "check_missing" });
  });

  it("sends no agent of a team to work again when only the opinion is missing", async () => {
    await switchOn(shop, "parallel");
    const parts = [1, 2].flatMap((nr) => [
      partOf(`part-${nr}`, writes(`${nr}/x.txt`, "x\n")),
      partOf(`part-${nr}`, done),
    ]);
    const { small, large } = await scene(
      [REPAIR, done, ...parts],
      [says(text("Μου αρέσει πολύ."))],
    );
    await shop.cli(["run", "Διόρθωσε", ...EDITS]);
    shop.git("commit", "--quiet", "-am", "διορθωμένο");
    const two = ["--part", "1: γράψε το 1/x.txt", "--part", "2: write 2/x.txt"];
    const until = ["--until", "το κείμενο είναι φιλικό"];
    const ran = await shop.cli(["run", "Δύο", ...EDITS, ...two, ...until, "--json"]);
    await switchOff(shop, "parallel");
    expect(ran.json(), flat(ran)).toMatchObject({ state_reason: "check_missing" });
    expect(checksOf(ran)).toMatchObject([{ outcome: "passed" }, { outcome: "missing" }]);
    expect([small, large].map(({ player }) => player.requests.length)).toEqual([6, 1]);
    expect(flat(ran)).not.toContain("does the rest");
  });

  it("stays the same when the conversation goes on", async () => {
    const { small } = await scene([REPAIR, done]);
    await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "the tests pass"]);
    await small.goOn(cassetteOf([done]));
    const ran = await shop.cli(["run", "Κάτι ακόμα;", "--continue", "--json"]);
    expect(checksOf(ran)).toMatchObject([{ check_id: "goal-tests", outcome: "passed" }]);
  });

  it("about tests is refused in a project whose tests nobody knows, and begins nothing", async () => {
    const { small } = await scene([writes("a.txt", "x\n"), done]);
    shop.git("rm", "--quiet", "Makefile");
    shop.git("commit", "--quiet", "-m", "no tests that a file names");
    for (const until of ["a.txt exists and all tests pass", "τα τεστ περνάνε"]) {
      const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", until]);
      expect(ran.exit, flat(ran)).toBe(2);
      expect(flat(ran)).toContain(
        "the program knows no command for the tests of this project, so nothing could measure that they pass. Name the command in place of these words: --until '`COMMAND` passes'",
      );
    }
    expect(small.player.requests).toHaveLength(0);
    // Named, it is measured, and what it measures with stays as it was.
    const now = small.goOn(cassetteOf([BEND, done, BACK, REPAIR, done]));
    const until = "`sh check.test.sh` passes";
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", until]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(now, 2)).toContain("check.test.sh: it was changed");
  });

  it("is refused where it cannot be kept", async () => {
    await scene([done]);
    const wrong: [string[], string][] = [
      [["--mode", "plan", "--until", "the tests pass"], "a plan changes nothing"],
      [["--until", " "], "--until is empty"],
      [["--until", "α".repeat(4_001)], "--until has at most"],
    ];
    for (const [words, why] of wrong) {
      const ran = await shop.cli(["run", "x", ...words]);
      expect(ran.exit).toBe(2);
      expect(flat(ran)).toContain(why);
    }
    // The model that works reads both as one text, and the record has room for so much.
    const long = await shop.cli(["run", "α".repeat(99_990), "--until", "the tests pass"]);
    expect([long.exit, flat(long)]).toEqual([
      2,
      expect.stringContaining("the goal is too long. Put the text into a file of the project"),
    ]);
    expect(existsSync(shop.inProject("total.txt"))).toBe(true);
  });
});
