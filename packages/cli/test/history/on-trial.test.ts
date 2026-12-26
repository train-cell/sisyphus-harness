/**
 * A change on trial, and the switches (plan §10.4, §11.5). The switch of `evolve auto` is asked before each step, and no step ends a trial
 * because of it. So the person has to hear of the trial, and of the command that ends it.
 */
import { readFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, ruleOf } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const ID = "cand-on-trial";
const UNDO = `${BRAND.command} undo ${ID}`;
const NOBODY = "No new conversation gets it now. The ones that have it keep it.";
const RULES = new URL("../../../../policy/promotion.json", import.meta.url);

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  changes = await Changes.in(shop);
});
afterAll(() => shop.close());

/** What the person reads after this command, line by line. */
async function lines(words: readonly string[], isGreek = false): Promise<string[]> {
  const env = isGreek ? { ...shop.env, LANG: "el_GR.UTF-8" } : shop.env;
  const said = await shop.cli(["evolve", ...words], { env });
  expect(said.exit, said.err).toBe(0);
  return said.out.split("\n");
}

/** Which version of the change new conversations have, until one has the new one or `most` have begun. */
async function firstNew(most: number): Promise<string | undefined> {
  let arm: string | undefined;
  for (let begun = 0; begun < most && arm !== "new"; begun += 1)
    arm = (await changes.conversation())[ID];
  return arm;
}

it("is named after a switch went off, with how many get it and the way back", async () => {
  expect((await lines([])).join("\n")).not.toContain("On trial");
  await changes.onTrial(ID, "rule.tried", ruleOf("Κράτα τον κλάδο"));
  const none = [
    "! On trial now: Κρατά και τον κλάδο",
    "One in five new conversations of one project gets it. Ended so far: 0.",
    `No switch takes it back, but this does: ${UNDO}`,
  ];
  // The number of the rules, in words.
  expect(JSON.parse(readFileSync(RULES, "utf8"))).toMatchObject({ canary: { share: 0.2 } });
  expect(await lines([])).toEqual(expect.arrayContaining(none));
  expect(await lines(["auto", "off"])).toEqual(expect.arrayContaining(none));

  // It is so: a conversation that begins now gets the new version.
  expect(await firstNew(100)).toBe("new");
  await changes.step("promotion.promote", ID);
  expect(await lines(["auto", "off"])).toContain(
    "One in five new conversations of one project gets it. Ended so far: 1.",
  );
  const greek = await lines(["auto", "off"], true);
  expect(greek).toEqual(
    expect.arrayContaining([
      "! Δοκιμάζεται τώρα: Κρατά και τον κλάδο",
      "Την παίρνει μία στις πέντε νέες συνομιλίες ενός έργου. Τελείωσαν ως τώρα: 1.",
      `Κανένας διακόπτης δεν την αναιρεί, μόνο αυτό: ${UNDO}`,
    ]),
  );

  // The kill switch keeps it from new conversations, and it is not taken back by that either.
  const off = [none[0], NOBODY, none[2]];
  expect(await lines(["off"])).toEqual(expect.arrayContaining(off));
  expect(await lines([], true)).toContain(
    "Καμία νέα συνομιλία δεν την παίρνει τώρα. Όσες την έχουν την κρατούν.",
  );
  expect(await firstNew(40)).toBe("old");
  // This change brings a new part, so it hangs on the switch for new parts.
  const { owner } = shop.at;
  await owner.call("guards.set_killswitch", { evolution_enabled: true, growth_enabled: false });
  expect(await lines([])).toContain(NOBODY);
  await owner.call("guards.set_killswitch", { evolution_enabled: false, growth_enabled: true });
  expect(await lines([])).not.toContain(NOBODY);

  // The brake after five bad changes does the same.
  for (const number of [1, 2, 3, 4, 5]) {
    await changes.propose(`cand-bad${number}`, `rule.bad${number}`, ruleOf(`Κακή ιδέα ${number}`));
    await changes.decide(`cand-bad${number}`, "reject");
  }
  expect(await lines([])).toEqual(expect.arrayContaining(off));

  const undone = await shop.cli(["undo", ID, "--yes"]);
  expect(undone.exit, undone.err).toBe(0);
  expect((await lines([])).join("\n")).not.toContain("On trial");
});
