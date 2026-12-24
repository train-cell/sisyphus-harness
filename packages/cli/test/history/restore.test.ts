/** `restore --last-good`: the harness as it was when it was last known to be well, without a model and with every switch off (Appendix J4). */
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import type { Around, Reply } from "../support/terminal.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open();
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
const GOOD = ["restore", "--last-good"];

it("says that there is none before the first change, and what to say for one", async () => {
  const none = await shop.cli([...GOOD, "--yes"]);
  expect([none.exit, none.out]).toEqual([
    0,
    "There is no good state yet. The first change writes it down.\n",
  ]);
  const which = await shop.cli(["restore"]);
  expect([which.exit, which.err]).toEqual([2, expect.stringContaining("--last-good")]);
});

it("brings every part back in one step, with every switch off and no model", async () => {
  await changes.taught("lesson-rule", RULE, ruleOf("Γράφε σύντομα"));
  const kept = await shop.cli(["evolve", "keep"], answers(["as the last good one?", "y"]));
  expect(kept.exit, kept.err).toBe(0);
  await changes.taught("lesson-worse", RULE, ruleOf("Γράφε μεγάλα κείμενα"));
  await changes.taught("lesson-setting", SETTING, settingOf(0.6, 900));

  await shop.cli(["evolve", "off"]);
  // No model is configured at all.
  shop.models({ providers: [] });
  const alone = await shop.cli(GOOD, inGreek());
  expect(alone.exit).toBe(3);
  expect(alone.err).toContain("(την κράτησες εσύ)");
  expect(alone.err).toContain("Από τότε μπήκαν σε χρήση 2 αλλαγές.");
  expect(alone.err).toMatch(/· rule\.for-\w+ +επιστρέφει: [0-9a-f]{12}/);
  expect(alone.err).toMatch(/· context\.for-\w+ +φεύγει/);
  expect(await changes.live(SETTING)).not.toBeNull();

  const done = await shop.cli(GOOD, answers(["Bring this state back?", "yes"]));
  expect(done.exit, done.err).toBe(0);
  expect(done.out).toContain("✓ 2 parts are back");
  expect(readFileSync(changes.liveFile(RULE, "RULE.md"), "utf8")).toContain("Γράφε σύντομα");
  expect(await changes.live(SETTING)).toBeNull();
  const again = await shop.cli([...GOOD, "--yes"]);
  expect([again.exit, again.out]).toEqual([0, expect.stringContaining("Everything is as in")]);
  await shop.cli(["evolve", "on"]);
});

it("leaves what a person has edited, shows it, and brings the rest back", async () => {
  await changes.taught("lesson-third", RULE, ruleOf("Από το πρόγραμμα"));
  await changes.taught("lesson-fourth", SETTING, settingOf(0.7, 900));
  const file = changes.liveFile(RULE, "RULE.md");
  chmodSync(file, 0o644);
  appendFileSync(file, "- Από μένα\n");
  const done = await shop.cli([...GOOD, "--yes", "--json"]);
  expect(done.exit).toBe(7);
  expect(done.err).toMatch(/! rule\.for-\w+ +stays: a person has edited it/);
  expect(done.json()).toMatchObject({
    parts: [{ artifact_id: SETTING, to_sha256: null }],
    left: [{ artifact_id: RULE, code: "ERR_HUMAN_DRIFT_DETECTED" }],
  });
  expect(readFileSync(file, "utf8")).toContain("- Από μένα");
  // Only the edited one is left: there is nothing to ask, and it does not count as well.
  const rest = await shop.cli(GOOD, inGreek());
  expect(rest.exit).toBe(7);
  expect(rest.out).toContain("μένει: το άλλαξε κάποιος με το χέρι");
});
