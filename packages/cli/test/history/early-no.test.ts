/**
 * A no of the person to a change that does not wait for them yet (plan §7.4, §10.1, §10.3). A trial can wait two weeks for a critic, and
 * the question after the yes of the gate comes only with the next step of the engine. What the engine does with a trial whose change is
 * gone is in `python/tests/harness_evolve/prove/test_prover.py`.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, ruleOf } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  changes = await Changes.in(shop);
});
afterAll(() => shop.close());

const status = async (id: string) => (await changes.story(id)).status;

it.each([
  ["while its trial still waits", "defer"],
  ["right behind the yes of the gate", "accept"],
] as const)("counts %s, and a yes does not", async (_, word) => {
  const id = `cand-${word}`;
  await changes.propose(id, "rule.verify", ruleOf(`Γράφε μόνο ερωτήσεις ${word}`));
  // A word that decides nothing leaves the change on trial.
  const open = { check: "runs", state: "open", code: "DEFER_NOT_READABLE_NOW" } as const;
  const checks = [{ ...open, text: "a run does not read now", value: null, needed: null }];
  await changes.decide(id, word, undefined, word === "defer" ? checks : undefined);
  expect(await status(id)).toBe("evaluating");
  const yes = await shop.cli(["evolve", "approve", id, "--yes"]);
  expect([yes.exit, yes.err]).toEqual([2, expect.stringContaining("does not wait for you")]);
  // The list has the same words for how it stands. Nothing is set aside for its trial here.
  const listed = "waits, and nobody can try it";
  expect(yes.err).toContain(`it is "${listed}"`);
  expect((await shop.cli(["evolve"])).out).toContain(listed);
  const no = await shop.cli(["evolve", "reject", id, "--yes"]);
  expect(no.exit, no.err).toBe(0);
  expect(await status(id)).toBe("rejected");
  // The next step of the engine has nothing to go on with.
  await expect(changes.step("promotion.start_shadow", id, "somewhere")).rejects.toThrow();
  expect(await status(id)).toBe("rejected");
});
