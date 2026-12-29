/**
 * What `plugin add` says and does about the way of a plugin into use (plan §12, §10.3): whether a trial can show that it helps, what the trial may use,
 * who begins it, and which switches the yes switches on. Then what `evolve` says about a change that waits for its trial, and that one without money
 * is no riddle. With the real kernel, store, kit and engine.
 * stands in: the replay server for a real model. No trial is begun here: `brought-story.test.ts` begins one.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import { candidatesOf, GREEK, isInStore, Strangers, TEMPLATE } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const PACK_TEMPLATE = join(TEMPLATE, "..", "toolpack_template");
const [QUESTION, NEEDS] = ["with these rights?", ["tools.deferral", "tools.grown"]] as const;
const LONG = 600_000;
const strangers = new Strangers();
let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await Changes.in(shop);
}, LONG);
beforeEach(async () => {
  await shop.scene([says(text("Έτοιμο."))]);
  await set("evolve.propose", "on");
  for (const flag of NEEDS) await set(flag, "off");
}, LONG);
afterEach(closeReplays);
afterAll(async () => {
  strangers.close();
  await shop.close();
});

const set = async (flag: string, value: string) => {
  const said = await shop.cli(["flags", "set", flag, value]);
  expect(said.exit, said.out + said.err).toBe(0);
};
/** A tool pack made from the template. `examples`: with only so many of its cases. */
function pack(id: string, examples?: number): string {
  const folder = strangers.folder(PACK_TEMPLATE, id);
  const place = join(folder, "cases.json");
  const cases = JSON.parse(readFileSync(place, "utf8"));
  if (examples !== undefined) cases.positive = cases.positive.slice(0, examples);
  writeFileSync(place, JSON.stringify(cases));
  return folder;
}
const add = (folder: string, reply = "y", more: readonly string[] = [], env = {}) =>
  shop.cli(["plugin", "add", folder, "--license", "MIT", ...more], {
    ...{
      isTerminal: true,
      replies: [[env === GREEK ? "με αυτά τα δικαιώματα;" : QUESTION, reply]],
    },
    env: { ...shop.env, ...env },
  });
const inOne = (screen: string) => screen.replace(/\s+/g, " ");
const isOn = async (flag: string) => {
  const { items } = await shop.at.system.call("flags.list", { limit: 200 });
  return items.find((one) => one.flag_id === flag && one.model_id === "*")?.value;
};
const [ON, OFF] = [true, false].map((value) => ({ kind: "switch", value }));
/** The model of the scene with another price, or with none, or none at all. */
const priced = (provider: object, price?: object) =>
  shop.models({
    default: "far/dear",
    providers: [
      {
        id: "far",
        dialect: "openai",
        ...provider,
        models: [
          { id: "dear", context_window: 128_000, ...(price === undefined ? {} : { price }) },
        ],
      },
    ],
  });
const FAR = { base_url: "https://far.invalid/v1" };

describe("a tool pack that a trial can show something of", () => {
  it(
    "says before the question what the trial is, who begins it and what the yes switches on, and then all of it is so",
    async () => {
      const folder = pack("guest-sum");
      const done = await add(folder);
      expect(done.exit, done.out + done.err).toBe(0);
      const [asked = "", after = ""] = inOne(done.screen).split(QUESTION);
      for (const said of [
        "How it comes into use:",
        "replay/replay-model does 12 examples of the plugin with it and without it",
        "2,286 attempts with 68,580,000 tokens, within 14 days",
        "It works on this computer, so it costs no money.",
        "evolve prove CHANGE",
        "evolve approve CHANGE",
        "Your yes also switches on tools.deferral, tools.grown, for every model",
      ])
        expect(asked).toContain(said);
      expect(after).toContain("It is NOT in use yet");
      expect(after).toContain("switched on: tools.deferral, tools.grown");
      expect(after).not.toContain("nothing begins that trial");

      const [change, ...others] = await candidatesOf(shop, "guest-sum");
      expect(others).toEqual([]);
      expect(change).toMatchObject({ status: "staged", trust_ring: "ring_2b" });
      expect(change?.contract.expected_fixes).toHaveLength(12);
      expect(change?.contract.weakness).toContain("and the licence MIT");
      for (const flag of NEEDS) expect(await isOn(flag)).toEqual(ON);

      // What waits for it is said by the other commands too, in both languages.
      const list = await shop.cli(["evolve"]);
      expect(list.out).toContain("waits for its trial");
      expect((await shop.cli(["evolve"], { env: { ...shop.env, ...GREEK } })).out).toContain(
        "περιμένει τη δοκιμή της",
      );
      const whole = await shop.cli(["evolve", "show", change?.candidate_id ?? ""]);
      expect(inOne(whole.out)).toContain("set aside: at most 68,580,000 tokens, until ");
      expect(whole.out).toContain("evolve prove");
      const seen = (await shop.cli(["evolve", "--json"])).json() as { set_aside: object };
      expect(seen.set_aside).toEqual({
        [change?.candidate_id ?? ""]: { tokens: 68_580_000, usd: 0, until: expect.any(String) },
      });

      // The same command again goes on where it was, and pays nothing twice.
      const again = await add(folder);
      expect(again.exit, again.out + again.err).toBe(0);
      expect(await candidatesOf(shop, "guest-sum")).toHaveLength(1);
      // Its switches are on already, so nothing is said about them.
      expect(again.screen).not.toContain("switches on");
      expect(again.screen).not.toContain("switched on");
    },
    LONG,
  );

  it(
    "says the same in Greek",
    async () => {
      const done = await add(pack("guest-greek"), "ν", [], GREEK);
      expect(done.exit, done.out + done.err).toBe(0);
      const all = inOne(done.screen);
      for (const said of [
        "Πώς μπαίνει σε χρήση:",
        "κάνει 12 παραδείγματα του πρόσθετου",
        "2.286 προσπάθειες με 68.580.000 tokens, μέσα σε 14 μέρες",
        "Τρέχει σε αυτόν τον υπολογιστή, οπότε δεν κοστίζει χρήματα.",
        "Το ναι σου ανοίγει και τους διακόπτες tools.deferral, tools.grown",
        "ΔΕΝ είναι ακόμα σε χρήση",
        "άνοιξαν: tools.deferral, tools.grown",
      ])
        expect(all).toContain(said);
    },
    LONG,
  );

  it(
    "a no leaves everything as it was, also the switches",
    async () => {
      const done = await add(pack("guest-not"), "n");
      expect(done.exit).toBe(3);
      expect(await isInStore(shop, "guest-not")).toBe(false);
      for (const flag of NEEDS) expect(await isOn(flag)).toEqual(OFF);
    },
    LONG,
  );

  it(
    "nothing is stored while the engine that would try it is off",
    async () => {
      await set("evolve.propose", "off");
      const done = await add(pack("guest-off"));
      expect(done.exit, done.out + done.err).toBe(4);
      expect(done.out + done.err).toContain("evolve on");
      expect(done.screen).not.toContain(QUESTION);
      expect(await isInStore(shop, "guest-off")).toBe(false);
    },
    LONG,
  );

  it(
    "a limit of the owner is said with its reason, and the plugin is not blamed for it",
    async () => {
      const limits = { trials: { max_per_cluster: 100, cooldown_hours: 0, max_per_day: 100 } };
      shop.limits({ ...limits, day: { max_tokens: 1_000_000 } });
      try {
        const done = await add(pack("guest-limit"));
        expect(done.exit, done.out + done.err).toBe(5);
        expect(done.err).toContain("does not fit into the budget now");
        expect(done.out + done.err).not.toContain("does not pass");
        expect(await isInStore(shop, "guest-limit")).toBe(false);
        // Nothing came of it, so nothing was switched on for it.
        for (const flag of NEEDS) expect(await isOn(flag)).toEqual(OFF);
      } finally {
        shop.limits(limits);
      }
    },
    LONG,
  );

  it.each([
    [
      "a price",
      () =>
        priced(FAR, {
          input_per_mtok: 3,
          cached_input_per_mtok: 0.3,
          output_per_mtok: 15,
          as_of: "2026-12-01",
        }),
      ["It can cost up to 1028.70 dollars", "which is 0.00 now", "flags set trust.night_dollars"],
    ],
    [
      "no price",
      () => priced(FAR),
      [
        "Nobody has said what far/dear costs, so nothing begins with it",
        // What was set aside without a price stays without one, so a price that comes after the yes helps nobody.
        "write its price into config/models.json before you say yes",
      ],
    ],
    [
      "no model",
      () => shop.models({ providers: [] }),
      ["No model is set up yet", "models find", "set it up before you say yes"],
    ],
  ])(
    "with %s the person reads what that means before they answer",
    async (_, models, sentences) => {
      models();
      const done = await add(pack("guest-price"), "n");
      expect(done.exit, done.out + done.err).toBe(3);
      for (const said of sentences) expect(inOne(done.screen)).toContain(said);
      expect(done.screen).not.toContain("costs no money");
    },
    LONG,
  );
});

describe("--fixed", () => {
  it(
    "is refused before the question for a file that is no list of cases, and for a plugin that is not in use yet",
    async () => {
      const folder = pack("guest-fixed");
      const place = join(folder, "..", "guest-fixed.json");
      const good = [{ input: { tool: "sum", args: { numbers: [1] } }, answer: { result: 1 } }];
      const files = ["[", "[]", '[{"input": "sum 1"}]', '[{"input": {"tool": "sum", "args": {}}}]'];
      for (const content of files) {
        writeFileSync(place, content);
        const done = await add(folder, "y", ["--fixed", place]);
        expect([done.exit, content], done.out + done.err).toEqual([2, content]);
        expect(done.err).toContain("is a list of cases as in cases.json");
        expect(done.out).toBe("");
        expect(done.screen).not.toContain(QUESTION);
      }
      const missing = await add(folder, "y", ["--fixed", `${place}.not`], GREEK);
      expect([missing.exit, missing.err]).toEqual([
        2,
        expect.stringContaining("είναι μια λίστα με περιπτώσεις"),
      ]);
      writeFileSync(place, JSON.stringify(good));
      const early = await add(folder, "y", ["--fixed", place]);
      expect(early.exit).toBe(2);
      expect(inOne(early.err)).toContain("only with one whose ID is in use already");
      expect(await isInStore(shop, "guest-fixed")).toBe(false);
    },
    LONG,
  );
});

describe("a plugin that no trial can show anything of", () => {
  it(
    "says so before the question, and afterwards everybody says that nobody can try it",
    async () => {
      const done = await add(pack("guest-few", 11));
      expect(done.exit, done.out + done.err).toBe(0);
      const [asked = "", after = ""] = inOne(done.screen).split(QUESTION);
      expect(asked).toContain("a trial needs 12 examples, and its cases.json has 11");
      expect(asked).toContain("it does NOT come into use");
      expect(asked).not.toContain("switches on");
      expect(after).toContain("NOT in use");
      for (const flag of NEEDS) expect(await isOn(flag)).toEqual(OFF);

      const [change] = await candidatesOf(shop, "guest-few");
      const id = change?.candidate_id ?? "";
      expect((await shop.cli(["evolve"])).out).toContain("waits, and nobody can try it");
      const whole = await shop.cli(["evolve", "show", id]);
      expect(inOne(whole.out)).toContain("nobody can try it, because nothing is set aside");
      expect(whole.out).not.toContain("evolve prove");
      const refused = await shop.cli(["evolve", "prove", id, "--yes"]);
      expect(refused.exit, refused.out + refused.err).toBe(6);
      expect(refused.err).toContain("nothing is set aside for the trial of this change");
      const greek = await shop.cli(["evolve", "prove", id, "--yes"], {
        env: { ...shop.env, ...GREEK },
      });
      expect(greek.err).toContain("δεν έχει κρατηθεί τίποτα για τη δοκιμή");
      // The way that it names works.
      const undone = await shop.cli(["undo", id, "--yes"]);
      expect(undone.exit, undone.out + undone.err).toBe(0);
    },
    LONG,
  );

  it(
    "a hook has another way, and it is named",
    async () => {
      const done = await add(strangers.folder(TEMPLATE, "guest-hook"), "n");
      const said = inOne(done.screen);
      expect(said).toContain("No trial can show what a hook is worth");
      expect(said).toMatch(/hooks approve \S+/);
    },
    LONG,
  );
});

describe("evolve prove", () => {
  it(
    "takes only a change that waits for its trial, and begins nothing without a yes",
    async () => {
      const unknown = await shop.cli(["evolve", "prove", "nobody", "--yes"]);
      expect(unknown.exit).toBe(2);
      const done = await add(pack("guest-prove"));
      expect(done.exit, done.out + done.err).toBe(0);
      const [change] = await candidatesOf(shop, "guest-prove");
      const id = change?.candidate_id ?? "";
      const alone = await shop.cli(["evolve", "prove", id]);
      expect(alone.exit).toBe(3);
      const no = await shop.cli(["evolve", "prove", id], {
        ...{ isTerminal: true, replies: [["Begin the trial now?", "n"]] },
      });
      expect(no.exit, no.out + no.err).toBe(3);
      expect(inOne(no.screen)).toContain("set aside: at most 68,580,000 tokens");
      // Nobody has measured the model, so nobody may judge, and the person reads what to do.
      const missing = await shop.cli(["evolve", "prove", id, "--yes", "--json"]);
      expect(missing.exit, missing.out + missing.err).toBe(6);
      expect(missing.json()).toMatchObject({ candidate_id: id, status: "staged" });
      const refused = await shop.cli(["evolve", "reject", id, "--yes"]);
      expect(refused.exit, refused.out + refused.err).toBe(0);
      const over = await shop.cli(["evolve", "prove", id, "--yes"]);
      expect(over.exit).toBe(6);
      expect(over.err).toContain("waits for no trial");
    },
    LONG,
  );
});
