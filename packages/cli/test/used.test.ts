/**
 * What a run used stands in its record when it ends (plan §4 rule 6, §10.7): the flags that changed something, and the skills, rules and
 * settings that the model really got. Everything here is the real program with the real kernel, store and memory program.
 * stands in: the replay server, for a real model, which would cost money.
 */
import type { UsedParts } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { usedIn } from "../src/work/used.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "./support/changes.ts";
import { heardOf } from "./support/heard.ts";
import { measured } from "./support/profile.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const turned = async (flag: string, value: "on" | "off") => {
  const done = await shop.cli(["flags", "set", flag, value]);
  expect(done.exit, done.err).toBe(0);
};

/** What the observer hears of the newest run. */
async function usedBy(goal: string, ...more: string[]): Promise<UsedParts | null | undefined> {
  const looks = calls(call("c1", "read"), args({ path: "a.txt" }));
  await shop.modelSays([looks, says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", goal, "-m", "ask", "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  return heardOf(shop.at.system, run_id);
}

const idsOf = (used: UsedParts | null | undefined) => used?.parts.map(({ part_id }) => part_id);
const flagsOf = (used: UsedParts | null | undefined) => used?.flags.map(({ flag_id }) => flag_id);

/** What `flags` shows to the person. */
const timesOf = async (flag: string): Promise<number | undefined> => {
  const { flags } = (await shop.cli(["flags", "--json"])).json() as {
    flags: { flag_id: string; times_used_30d: number }[];
  };
  return flags.find(({ flag_id }) => flag_id === flag)?.times_used_30d;
};

describe("a run says at its end what it used", () => {
  it("nothing, when nothing was switched on and nothing was learned", async () => {
    expect(await usedBy("Τι κάνει το έργο;")).toEqual({ flags: [], parts: [], offered: [] });
  });

  it("the skill that the model got, with its tokens, and the one that it could have got", async () => {
    await turned("skills.fitting", "on");
    const skillOf = (word: string) => ({
      "SKILL.md": `---\nname: ${word}\ndescription: About ${word}.\nmetadata:\n  triggers-en: "${word} table"\n---\nRead it slowly.\n`,
    });
    await changes.tried("cand-tides", "skill.tides", skillOf("tides"));
    await changes.tried("cand-stars", "skill.stars", skillOf("stars"));
    const used = await usedBy("Read the tides table");
    expect(idsOf(used)).toEqual(["skill.tides"]);
    expect(used?.parts[0]?.tokens).toBeGreaterThan(10);
    expect(used?.offered).toEqual(["skill.stars"]);
    expect(flagsOf(used)).toEqual(["skills.fitting"]);
    const idle = await usedBy("Καλημέρα");
    expect([idle?.parts, idle?.offered, idle?.flags]).toEqual([
      [],
      ["skill.stars", "skill.tides"],
      [],
    ]);
    await turned("skills.fitting", "off");
    expect(await usedBy("Read the tides table")).toEqual({ flags: [], parts: [], offered: [] });
    // The figure is about what has happened, so it stays when the flag is off again.
    expect(await timesOf("skills.fitting")).toBe(1);
    expect((await shop.cli(["flags"])).out).toMatch(/^off +skills\.fitting +1× /mu);
  });

  it("the lines that had room, and a setting that adds no word", async () => {
    await changes.taught("lesson-rule", RULE, ruleOf("Κράτα το μήνυμα μικρό"));
    const used = await usedBy("Τι κάνει το έργο;");
    expect(idsOf(used)).toEqual([RULE]);
    expect(used?.parts[0]?.tokens).toBeGreaterThan(0);
    await changes.tried("cand-room", SETTING, settingOf(0.7, 0));
    const without = await usedBy("Τι κάνει το έργο;");
    expect(without?.parts).toEqual([{ part_id: SETTING, tokens: 0 }]);
    expect(without?.offered).toEqual([RULE]);
  });

  it("a trial tells it too, and its flags are not counted", async () => {
    await turned("tools.deferral", "on");
    const before = await timesOf("tools.deferral");
    const used = await usedBy("Τι κάνει το έργο;", "--parts", shop.inProject("."));
    expect(flagsOf(used)).toEqual(["tools.deferral"]);
    expect(await timesOf("tools.deferral")).toBe((before ?? 0) + 1);
    await turned("tools.deferral", "off");
  });
});

/** A name begins like a stored key of the person, and the kernel cannot know that it is no more than that. */
it("a skill that is called like the beginning of a stored key keeps no run from its end", async () => {
  await turned("skills.fitting", "on");
  const text =
    "---\nname: github_pr-review\ndescription: About pull requests.\n---\nRead it slowly.\n";
  await changes.tried("cand-pulls", "skill.github_pr-review", { "SKILL.md": text });
  const value = ["github", "pat", "11ABCDEFG0123456789abcdefghijklmnop"].join("_");
  await shop.at.owner.call("trust.secret_set", { name: "github", value });
  // The run ends, and says everything else.
  const used = await usedBy("Read the tides table");
  expect(idsOf(used)).toContain("skill.tides");
  expect(used?.offered).toContain("skill.stars");
  expect(JSON.stringify(used)).not.toContain("github");
  await shop.at.owner.call("trust.secret_delete", { name: "github" });
  await turned("skills.fitting", "off");
});

it("a script of the model counts once for each time that it ran", async () => {
  await turned("tools.code_mode", "on");
  const script = (id: string) =>
    calls(call(id, "code"), args({ script: "return (await tools.read({ path: 'a.txt' })).text" }));
  const run = async () => {
    await shop.modelSays([script("c1"), script("c2"), says(text("Έτοιμο."))]);
    const done = await shop.cli(["run", "Διάβασε το a.txt", "-m", "ask", "--json"]);
    expect(done.exit, done.err).toBe(0);
    const { run_id } = done.json() as { run_id: string };
    return (await shop.at.system.call("run.events", { run_id, limit: 1 })).events[0]?.payload;
  };
  // A model that nobody has measured gets no scripts, so the flag changes nothing for it.
  await run();
  expect(await timesOf("tools.code_mode")).toBe(0);
  await measured(shop, { code_mode: true });
  expect(await run()).toMatchObject({ profile: { id: "mine", source: "owner" } });
  expect(await timesOf("tools.code_mode")).toBe(2);
  await turned("tools.code_mode", "off");
});

describe("names that the kernel would refuse", () => {
  it("are left out, because the run has to end", () => {
    const many = Array.from({ length: 300 }, (_, at) => `skill.s${at}`);
    const used = usedIn({
      modelId: "small",
      fired: { "hooks.enabled": 0, "tools.shortlist": 1 },
      parts: [
        { part_id: "skill.a", tokens: 3 },
        { part_id: "ένα skill", tokens: 3 },
      ],
      offered: ["skill.a", "a b", ...many, ...many],
    });
    expect(used.flags).toEqual([{ flag_id: "tools.shortlist", times: 1 }]);
    expect(used.parts).toEqual([{ part_id: "skill.a", tokens: 3 }]);
    expect(used.offered).toHaveLength(256);
    expect(used.offered).not.toContain("skill.a");
  });
});
