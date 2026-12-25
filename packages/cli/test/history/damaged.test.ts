/** A change whose record somebody has damaged: the person still sees it, and can take it back (plan §10.4, Appendix J4). */
import { renameSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { cells } from "../../src/show/look.ts";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import type { Around, Reply } from "../support/terminal.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "../tui/support/desk.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const inGreek = (around: Around = {}): Around => ({
  ...around,
  env: { ...shop.env, LANG: "el_GR.UTF-8" },
});
const answers = (...replies: Reply[]): Around => ({ isTerminal: true, replies });
const SUMMARY = "UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = ?";
const WORD = "UPDATE gate_decisions SET decision_json = '{' WHERE candidate_id = ?";

it("stands in the history with its part, and goes back with one word", async () => {
  await changes.taught("lesson-first", RULE, ruleOf("Γράφε σύντομα"));
  await changes.taught("lesson-hurt", RULE, ruleOf("Γράφε σύντομα", "Βάλε πάντα emoji"));
  expect((await shop.cli(["doctor", "--no-servers"])).out).toMatch(/Its own parts +in order/);
  changes.damage("lesson-hurt", SUMMARY);

  for (const around of [{}, inGreek({ columns: 48 })]) {
    const shown = await shop.cli(["history"], around);
    expect(shown.exit, shown.err).toBe(0);
    expect(shown.out).toMatch(/lesson-hurt .*\n? *.*(?:damaged|χαλασμένη)/);
    expect(shown.out).toContain("lesson-first");
    // There was no task yet, so nothing stands above.
    expect(shown.out).toMatch(/^(?:What the harness|Τι άλλαξε)/);
  }
  const seen = await shop.cli(["evolve", "show", "lesson-hurt"], inGreek({ columns: 48 }));
  expect(seen.exit, seen.err).toBe(0);
  expect(seen.out).toContain(RULE);
  expect(seen.out).toContain("δεν διαβάζεται");
  expect(seen.out).toContain("undo lesson-hurt");
  expect(seen.out).not.toContain("evolve approve");
  for (const line of seen.out.split("\n")) expect(cells(line), line).toBeLessThanOrEqual(48);

  const done = await shop.cli(["undo", "lesson-hurt"], inGreek(answers(["Να αναιρεθεί;", "ναι"])));
  expect(done.exit, done.err).toBe(0);
  expect(done.err).toContain(`χαλασμένη αλλαγή στο ${RULE}`);
  expect((await changes.story("lesson-hurt")).status).toBe("rolled_back");
  // Nobody had asked for the damage, so the doctor is where one hears of it.
  const out = (await shop.cli(["doctor", "--no-servers"])).out.replace(/\s+/g, " ");
  expect(out).toMatch(/! Its own parts rule\.for-\w+: a part of its record is damaged;/);
  expect(out).toContain(
    `(ERR_LEDGER_CORRUPT) → ${BRAND.command} history --changes names the changes`,
  );
});

it("is named when it goes along with an earlier one", async () => {
  await changes.taught("lesson-base", RULE, ruleOf("Α"));
  await changes.taught("lesson-top", RULE, ruleOf("Α", "Β"));
  changes.damage("lesson-top", SUMMARY);
  const asked = await shop.cli(["undo", "lesson-base"], answers(["Take all of this back?", "yes"]));
  expect(asked.exit, asked.err).toBe(0);
  expect(asked.err).toMatch(/go with it:\n {2}lesson-top: a damaged change of rule\./);
  for (const id of ["lesson-base", "lesson-top"])
    expect((await changes.story(id)).status).toBe("rolled_back");
});

it("gets no yes, on the command line and on the screen, and a no ends it", async () => {
  for (const [id, sql] of [
    ["lesson-row", SUMMARY],
    ["cand-word", WORD],
  ] as const) {
    if (sql === WORD) {
      await changes.propose(id, RULE, ruleOf("Γράφε με σειρά"));
      await changes.decide(id, "accept");
      await changes.step("promotion.start_shadow", id, "pilot");
    } else await changes.propose(id, RULE, ruleOf("Γράφε στη σειρά"), id);
    changes.damage(id, sql);
    const yes = await shop.cli(["evolve", "approve", id, "--yes"], inGreek());
    expect(yes.exit, `${id}: ${yes.out}`).toBe(2);
    const at = new Opened(shop);
    await at.desk.open();
    await at.desk.submit(`/evolve approve ${id}`);
    expect(at.question).toBeNull();
    expect(at.lines.join("\n")).toMatch(/damaged|does not wait/);
    const shown = await shop.cli(["evolve", "show", id]);
    expect(shown.out).toContain("cannot be read any more");
    expect((await shop.cli(["undo", id, "--yes"])).exit).toBe(0);
    expect(["rejected", "undecided", "rolled_back"]).toContain((await changes.story(id)).status);
  }
});

it("is shown also when only the files of its version are gone", async () => {
  const sha256 = await changes.propose("lesson-files", RULE, ruleOf("Γ"), "lesson-files");
  const versions = join(changes.liveFile(RULE, ""), "..", "versions");
  renameSync(join(versions, sha256), join(shop.at.home, "gone"));
  const shown = await shop.cli(["evolve", "show", "lesson-files"]);
  expect(shown.exit, shown.err).toBe(0);
  expect(shown.out).toContain("cannot be read any more");
  expect((await shop.cli(["evolve", "approve", "lesson-files", "--yes"])).err).toContain("undo");
  expect((await shop.cli(["evolve", "reject", "lesson-files", "--yes"])).exit).toBe(0);
});
