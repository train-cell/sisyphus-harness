/** `run --until` (plan §7.6): the person says when it is done. Tests are asked first, a model second, with the real program and a real kernel. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, runsIn } from "./support/team.ts";
import { twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  // The tests of this project are the ones of its owner, who lets them run.
  writeFileSync(join(shop.at.home, "config", "rules.toml"), RULES, { mode: 0o600 });
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const rule = (id: string, prefix: string[], matches: string, other: string) => `
[[command]]
id = "${id}"
decision = "allow"
prefix = ${JSON.stringify(prefix)}
reason = "the owner says so"
match = ["${matches}"]
not_match = ["${other}"]
`;
const RULES = `version = 1
policy_version = "1.0.1"
${rule("own-tests", ["make", "test"], "make test", "make all")}${rule("own-copy", ["cp"], "cp a b", "mv a b")}${rule("own-check", ["sh", "check.test.sh"], "sh check.test.sh", "sh a.sh")}${rule("own-all", ["sh", "all.sh"], "sh all.sh", "sh a.sh")}`;
const EDITS = ["--mode", "accept-edits"];
const done = says(text("Έτοιμο."));
const finds = (met: boolean, why: string) =>
  says(text(`Διάβασα τα αρχεία.\n${JSON.stringify({ met, why })}`));
const REVIEWER = { routing: { reviewer: "large/replay-model" } };

const KEPT = 'test "$(cat total.txt)" = 3\n';
const REPAIR = bash("cp three total.txt", "r1");
const BEND = bash("cp bent check.test.sh", "b1");
/** The tests of this project pass when `check.test.sh` finds nothing wrong with `total.txt`. */
async function scene(worker: unknown[], reviewer: unknown[] = UNASKED) {
  const models = await twoModels(shop, worker, reviewer, REVIEWER);
  writeFileSync(shop.inProject("Makefile"), "test:\n\t@sh check.test.sh\n");
  writeFileSync(shop.inProject("check.test.sh"), KEPT);
  writeFileSync(shop.inProject("total.txt"), "2\n");
  for (const [name, words] of Object.entries({ three: "3\n", bent: "true\n", kept: KEPT }))
    writeFileSync(shop.inProject(name), words);
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "tests");
  return models;
}
const heard = ({ player }: ReplayServer, at: number): string =>
  player.requests[at]?.request.messages.map(({ text: said }) => said).join("\n") ?? "";
const checksOf = (ran: { json: () => unknown }) =>
  (ran.json() as { checks: { check_id: string; outcome: string; detail: string }[] }).checks;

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
    const { small } = await scene([BEND, done, bash("cp kept check.test.sh", "k1"), REPAIR, done]);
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

  it("is not met when the model gives no opinion that can be read", async () => {
    await scene([REPAIR, done], [says(text("Μου αρέσει πολύ."))]);
    const ran = await shop.cli(["run", "Διόρθωσε", ...EDITS, "--until", "it is nice", "--json"]);
    expect(ran.exit).not.toBe(0);
    expect(ran.json()).toMatchObject({ state_reason: "check_missing" });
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
    const back = bash("cp kept check.test.sh", "k1");
    const now = small.goOn(cassetteOf([BEND, done, back, REPAIR, done]));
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
    expect(existsSync(shop.inProject("total.txt"))).toBe(true);
  });
});
