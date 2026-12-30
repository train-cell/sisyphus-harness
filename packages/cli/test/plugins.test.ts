/**
 * `plugins`: what each plugin is used for in 30 days and what follows from it (plan §10.7, H3, H12). Real tasks of the real program, the real
 * observer, the real engine and the real store. The ninety days on a moved clock stand in `python/tests/harness_evolve/homeostasis`.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { pluginWords } from "../src/plugins/words.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "./support/changes.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

const ROOT = join(import.meta.dirname, "../../..");
let shop: Workshop;
let changes: Changes;
let greek: Around;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  greek = { env: { ...shop.env, LANG: "el_GR.UTF-8" } };
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const plugins = (words: readonly string[], around: Around = {}) =>
  shop.cli(["plugins", ...words], around);
interface Said {
  readonly accounts: readonly {
    readonly organ_id: string;
    readonly state: string;
    readonly reason: string;
    readonly numbers: Readonly<Record<string, number | null>>;
  }[];
  readonly proposals: readonly { readonly organ_id: string; readonly kind: string }[];
}
const said = async (...words: string[]) => (await plugins([...words, "--json"])).json() as Said;
/** What the owner has switched on looks at the tasks that have ended. */
const observed = () =>
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "harness_evolve", "observe", "--app-home", shop.at.home],
    { cwd: ROOT },
  );

describe("in both languages", () => {
  it("there are words for every reason, state and refusal of the engine", () => {
    const folder = join(ROOT, "python/harness_evolve/homeostasis");
    const source = readdirSync(folder)
      .filter((name) => name.endsWith(".py"))
      .map((name) => readFileSync(join(folder, name), "utf8"))
      .join("\n");
    const reasons = [...source.matchAll(/^ {4}[A-Z_]+ = "([a-z_]+)"/gm)].map(([, code]) => code);
    expect(reasons.length).toBeGreaterThan(20);
    const refusals = [...source.matchAll(/EvolveFailure\("(ERR_[A-Z_]+)"/g)].map(([, one]) => one);
    refusals.push("ERR_ARCHIVED", "ERR_ORGAN_DISABLED");
    const problems = [...source.matchAll(/Problem\("([a-z_]+)"/g)].map(([, code]) => code);
    expect(problems.length).toBeGreaterThan(3);
    const numbers = {
      ...{ uses: 1, errors: 0, wrong: 0, offered: 1, days_in_state: 3, prompt_tokens_30d: null },
      money_usd_30d: null,
    };
    for (const language of ["en", "el"] as const) {
      const words = pluginWords(language);
      for (const reason of [...reasons, "owner", "alike"])
        expect(words.reasons[reason ?? ""]?.(numbers), reason).toMatch(/\S/);
      expect(refusals.length).toBeGreaterThan(3);
      for (const code of refusals) expect(words.refused[code ?? ""]?.("x"), code).toContain("x");
      for (const code of problems)
        expect(words.problems[code ?? ""]?.("x", "ERR_Y"), code).toMatch(/\S/);
    }
    const contract = readFileSync(join(ROOT, "schemas/organ.schema.json"), "utf8");
    const { enum: kinds } = JSON.parse(contract).$defs.OrganKind as { enum: string[] };
    expect(Object.keys(pluginWords("el").kinds)).toEqual(kinds);
    expect(Object.keys(pluginWords("el").reasons)).toEqual(Object.keys(pluginWords("en").reasons));
  });

  it("a plugin that an open change holds comes with what a person can do", () => {
    for (const language of ["en", "el"] as const) {
      const told = pluginWords(language).problems.not_put_away;
      const held = told?.("memory-policy", "ERR_CANDIDATE_OPEN");
      expect(held).not.toContain("ERR_");
      for (const way of [" evolve", " evolve reject", " plugins archive memory-policy"])
        expect(held).toContain(way);
      expect(told?.("memory-policy", "ERR_Y")).toContain("ERR_Y");
    }
  });
});

describe("what real tasks have used", () => {
  it("is nothing at first", async () => {
    expect((await plugins([])).out).toMatch(/^There are no plugins, and nothing has been learned/);
    expect((await plugins([], greek)).out).toMatch(/^Δεν υπάρχουν πρόσθετα/);
  });

  it("a home that nobody has used yet stays as it is", async () => {
    const home = join(shop.at.home, "never-used");
    const there = { env: { ...shop.env, APP_HOME: home } };
    for (const [words, exit] of [
      [[], 0],
      [["review"], 0],
      [["archive", "x", "-y"], 2],
      [["restore", "x"], 2],
    ] as const)
      expect([words, (await plugins(words, there)).exit]).toEqual([words, exit]);
    expect(existsSync(home)).toBe(false);
  });

  it("is counted, and what never has room is shown to the person", async () => {
    changes = await Changes.in(shop);
    for (const flag of ["evolve.observe"]) await shop.cli(["flags", "set", flag, "on"]);
    await changes.taught("lesson-rule", RULE, ruleOf("Κράτα το μήνυμα μικρό"));
    await changes.tried("cand-room", SETTING, settingOf(0.7, 0));
    // This run of the calendar was never carried out, so nobody knows what it works with.
    await shop.at.owner.call("run.cancel", { run_id: "run-night", reason: "user_cancelled" });
    for (let task = 0; task < 5; task += 1) {
      await shop.modelSays([says(text("Έτοιμο."))]);
      const done = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask"]);
      expect(done.exit, done.err).toBe(0);
    }
    expect((await said()).accounts.map(({ reason }) => reason)).toEqual(["new", "not_reported"]);
    observed();
    const { accounts, proposals } = await said();
    const [setting, rule] = accounts;
    expect([setting?.organ_id, setting?.numbers]).toEqual([
      SETTING,
      expect.objectContaining({ uses: 5, offered: 5, errors: 0, avg_prompt_tokens: 0 }),
    ]);
    // The setting leaves no room for learned lines.
    expect([rule?.organ_id, rule?.reason, rule?.numbers]).toEqual([
      RULE,
      "never_had_room",
      expect.objectContaining({ uses: 0, offered: 5 }),
    ]);
    expect(proposals).toEqual([expect.objectContaining({ organ_id: RULE, kind: "undo" })]);
    const shown = (await plugins([], greek)).out.replaceAll(/\s+/g, " ");
    expect(shown).toContain("χρησιμοποιήθηκε σε 5 εργασίες σε 30 μέρες");
    expect(shown).toContain("ρύθμιση για ένα μοντέλο · σε χρήση");
    expect(shown).toContain("σε 5 εργασίες δεν χώρεσαν αυτές οι γραμμές");
    expect(shown).toContain("Αποφασίζεις εσύ");
  });

  it("a review writes it down when the person has switched that on", async () => {
    const rows = async () =>
      (await shop.at.system.call("ledger.organ_accounts", { limit: 200 })).items;
    const off = await plugins(["review"]);
    expect(off.out).toMatch(/Nothing moves by itself[\s\S]*This review has changed nothing/);
    expect(await rows()).toEqual([]);
    expect((await shop.cli(["evolve", "on"])).out).toMatch(
      /plugins review marks what nobody uses +on/,
    );
    // It looks at the work that has just ended, because no other command does.
    await shop.modelSays([says(text("Έτοιμο."))]);
    await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask"]);
    expect((await plugins(["review"])).exit).toBe(0);
    expect(await rows()).toEqual([
      expect.objectContaining({ organ_id: SETTING, invocations_30d: 6, state: "active" }),
    ]);
  });
});

it("the help of the review says who does it by itself, and what has to be on for it", async () => {
  const { out } = await shop.cli(["plugins", "review", "--help"]);
  const said = out.replace(/\s+/g, " ");
  expect(said).toContain("needs the flag evolve.homeostasis");
  expect(said).toContain("While the lasting program runs, the night does the same");
  expect(said).not.toContain("by itself yet");
});

describe("what stops a review", () => {
  const list = () => join(shop.at.home, "config/homeostasis.json");
  afterEach(() => rmSync(list(), { force: true }));

  it("a list of the owner that does not read is named, and the plugins are still shown", async () => {
    writeFileSync(list(), "{");
    const seen = await plugins(["review"], greek);
    const shown = seen.out.replaceAll(/\s+/g, " ");
    expect(shown).toContain("η λίστα σου με όσα μένουν δεν διαβάζεται: config/homeostasis.json");
    expect(shown).toContain(SETTING);
    expect(shown).not.toMatch(/cannot|damaged|the list/);
  });

  it("the kill switch is named, because the flag alone moves nothing", async () => {
    const wish = { evolution_enabled: false, growth_enabled: false };
    await shop.at.owner.call("guards.set_killswitch", wish);
    expect((await plugins(["review"])).out).toContain("Evolution is switched off, so nothing");
    await shop.at.owner.call("guards.set_killswitch", {
      ...{ evolution_enabled: true, growth_enabled: true },
    });
    expect((await plugins(["review"])).out).not.toContain("Evolution is switched off");
  });
});

describe("a person puts a plugin away and brings it back", () => {
  it("after a question, and the next task works without it", async () => {
    const file = changes.liveFile(SETTING, "compaction.json");
    const before = readFileSync(file);
    const nobody = await plugins(["archive", SETTING]);
    expect([nobody.exit, nobody.err]).toEqual([3, expect.stringContaining("--yes")]);
    const no = await plugins(["archive", SETTING], {
      ...greek,
      isTerminal: true,
      replies: [["Να μπει στο αρχείο;", "όχι"]],
    });
    expect(no.exit).toBe(3);
    expect(readFileSync(file)).toEqual(before);
    const done = await plugins(["archive", SETTING, "--yes"], greek);
    expect([done.exit, done.out]).toEqual([0, expect.stringContaining(`✓ στο αρχείο: ${SETTING}`)]);
    expect((await said()).accounts.find((one) => one.organ_id === SETTING)?.state).toBe("archived");
    expect(await changes.live(SETTING)).toBeNull();
    // The learned line has room again.
    await shop.modelSays([says(text("Έτοιμο."))]);
    await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask"]);
    observed();
    const rule = (await said()).accounts.find((one) => one.organ_id === RULE);
    expect(rule?.numbers).toMatchObject({ uses: 1, offered: 7 });
    // With every switch off, too.
    await shop.cli(["evolve", "off"]);
    const back = await plugins(["restore", SETTING]);
    expect([back.exit, back.out]).toEqual([0, `✓ in use again: ${SETTING}\n`]);
    expect(readFileSync(file)).toEqual(before);
  });

  it("and hears in one sentence why something is refused", async () => {
    for (const [words, exit, why] of [
      [["archive", "δεν-υπάρχει", "-y"], 2, "δεν υπάρχει πρόσθετο"],
      [["restore", "δεν-υπάρχει"], 2, "δεν υπάρχει πρόσθετο"],
      [["archive", RULE, "-y"], 2, "δεν είναι πρόσθετο αλλά γραμμές που έμαθε"],
      [["restore", SETTING], 2, "δεν είναι στο αρχείο"],
    ] as const) {
      const done = await plugins(words, greek);
      expect([words, done.exit, done.err]).toEqual([words, exit, expect.stringContaining(why)]);
    }
    await shop.at.owner.call("ledger.pin_organ", { organ_id: SETTING, pinned: true });
    // Before the question, because nobody should say yes to something that is refused then.
    const pinned = await plugins(["archive", SETTING], { isTerminal: true });
    expect([pinned.exit, pinned.err]).toEqual([4, expect.stringContaining("is pinned")]);
    expect(pinned.err + pinned.out).not.toContain("goes into the archive");
    await shop.at.owner.call("ledger.pin_organ", { organ_id: SETTING, pinned: false });
  });

  it("turns on again what was turned off", async () => {
    await shop.at.owner.call("store.disable_organ", { artifact_id: SETTING });
    const off = await plugins(["archive", SETTING, "-y"], greek);
    expect([off.exit, off.err]).toEqual([4, expect.stringContaining("είναι ήδη κλειστό")]);
    const back = await plugins(["restore", SETTING]);
    expect([back.exit, back.out]).toEqual([0, `✓ in use again: ${SETTING}\n`]);
    const twice = await plugins(["archive", SETTING, "-y"]);
    expect(twice.exit).toBe(0);
    const again = await plugins(["archive", SETTING], { ...greek, isTerminal: true });
    expect([again.exit, again.err]).toEqual([4, expect.stringContaining("είναι ήδη στο αρχείο")]);
    await plugins(["restore", SETTING]);
  });
});
