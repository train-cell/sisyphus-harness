/** `evolve costs` and `evolve go-on`: what the changes of the harness cost and save, for the person (plan §10.5). The kernel and its clock are real. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import type { EvolutionAccounts } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { accountsText } from "../../src/history/costs.ts";
import { cells, lookOf } from "../../src/show/look.ts";
import { TRIAL_SURFACE } from "../../src/work/begin.ts";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import type { Around, Reply } from "../support/terminal.ts";
import { Workshop } from "../support/workshop.ts";

const DAY = 24 * 60 * 60 * 1000;
const folder = mkdtempSync(join(tmpdir(), "costs-"));
const clock = join(folder, "clock");
const pass = (days: number) => writeFileSync(clock, String(days * DAY));

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  pass(0);
  vi.stubEnv("HARNESS_CLOCK", clock);
  shop = await Workshop.open();
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(async () => {
  await shop.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const inGreek = (around: Around = {}): Around => ({
  ...around,
  env: { ...shop.env, LANG: "el_GR.UTF-8" },
});

/** A person at the terminal, who types this after these words. */
const answers = (...replies: Reply[]): Around => ({ isTerminal: true, replies });

/** A run of the engine below the one that asks for its trials, and what it uses. `null`: nobody knows the price. */
async function compares(
  run_id: string,
  tokens: number,
  cost_usd: number | null = 0,
): Promise<void> {
  const { system } = shop.at;
  const night = await system.call("run.get", { run_id: "run-night" });
  const contract = contractOf({
    ...{ run_id, session_id: night.contract.session_id, caps: { max_tokens: 1_000 } },
    editable_scope: [],
  });
  const wish = { contract, parent_run_id: "run-night", origin_id: "evolve_trial" } as const;
  await system.call("run.submit", { ...wish, command_id: randomUUID() });
  const asks = { run_id, lease_epoch: 0, attempt: 1, provider_id: "local" };
  const { entry_id } = await system.call("guards.reserve", {
    ...{ ...asks, tokens_high: tokens, cost_usd_high: cost_usd },
  });
  const used = { outcome: "used", tokens, ...(cost_usd === null ? {} : { cost_usd }) } as const;
  await system.call("guards.settle", { run_id, lease_epoch: 0, entry_id, ...used });
}

/** One try of a lesson, as the program begins it: in a conversation of its own, with nothing above it (work/room.ts). */
async function triesLesson(run_id: string, tokens: number): Promise<void> {
  const { system } = shop.at;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: TRIAL_SURFACE, mode: "accept_edits", model_profile: "default" },
    project_id: contractOf().project.project_id,
  });
  const contract = contractOf({
    ...{ run_id, session_id, caps: { max_tokens: 10_000 } },
    editable_scope: [],
  });
  await system.call("run.submit", { contract, origin_id: "replay", command_id: randomUUID() });
  const asks = { run_id, lease_epoch: 0, attempt: 1, provider_id: "local" };
  const wish = { ...asks, tokens_high: tokens, cost_usd_high: 0 };
  const { entry_id } = await system.call("guards.reserve", wish);
  const used = { outcome: "used", tokens, cost_usd: 0 } as const;
  await system.call("guards.settle", { run_id, lease_epoch: 0, entry_id, ...used });
}

/** A terminal of a person. */
const inColors = (columns: number) =>
  lookOf(
    {
      ...{ stdin: process.stdin, stderr: process.stderr, cwd: "/", env: { TERM: "xterm" } },
      stdout: Object.assign(new PassThrough(), { isTTY: true, columns }),
      interrupted: new AbortController().signal,
    },
    false,
  );

const costs = async () =>
  (await shop.cli(["evolve", "costs", "--json"])).json() as EvolutionAccounts;

describe("what the harness spends on itself", () => {
  it("is nothing at first", async () => {
    const seen = await shop.cli(["evolve", "costs"]);
    expect([seen.exit, seen.out]).toEqual([
      0,
      "The harness has not tried any change of itself yet.\n",
    ]);
    const greek = await shop.cli(["evolve", "costs"], inGreek());
    expect(greek.out).toBe("Το πρόγραμμα δεν έχει δοκιμάσει ακόμη καμία αλλαγή στον εαυτό του.\n");
    expect(await costs()).toMatchObject({ accounts: [], pause: null, since_last_costs: null });
    const none = await shop.cli(["evolve", "go-on"]);
    expect([none.exit, none.out]).toEqual([0, expect.stringContaining("It was not waiting")]);
  });

  it("shows what the tries of its lessons have used, also before any trial, and counts it in no month", async () => {
    await triesLesson("run-lesson-before", 2_000);
    await triesLesson("run-lesson-after", 400);
    const seen = await shop.cli(["evolve", "costs"]);
    expect(seen.out).toBe(
      [
        "The harness has not tried any change of itself yet.\n",
        "The tries of its lessons, in the last 30 days",
        "  spent  2,400 tokens",
        "A lesson repairs something wrong, so no month counts what its tries have spent.\n",
      ].join("\n"),
    );
    const greek = await shop.cli(["evolve", "costs"], inGreek({ columns: 48 }));
    expect(greek.out).toContain("Οι δοκιμές των μαθημάτων του");
    expect(greek.out).toContain("  ξόδεψε  2.400 tokens\n");
    for (const line of greek.out.split("\n")) expect(cells(line)).toBeLessThanOrEqual(48);
    expect(await costs()).toMatchObject({
      ...{ accounts: [], judged_from: null, since_last_costs: null },
      last_30_days: { spent: { tokens: 0 } },
      lessons: { last_30_days: { tokens: 2_400 }, set_aside_tokens: 0 },
    });
  });

  it("stands beside what each trial was for, also when nothing came of it", async () => {
    changes = await Changes.in(shop);
    await changes.propose("cand-short", RULE, ruleOf("Μίλα σύντομα"));
    await compares("run-compare", 900);
    const seen = await shop.cli(["evolve", "costs"]);
    expect(seen.exit, seen.err).toBe(0);
    expect(seen.out).toMatch(
      /The last 30 days\n +spent +900 tokens\n +saved +0 tokens\n +result +900 tokens more spent than saved\n/,
    );
    expect(seen.out).toMatch(/The first month ends on \d{4}-\d\d-\d\d\. Until then/);
    expect(seen.out).toMatch(/cand-short +900 tokens +- +Κρατά και τον κλάδο/);
    // Nobody has read it yet, so it has cost no time of theirs.
    expect(seen.out).not.toContain("Your time");
    const greek = await shop.cli(["evolve", "costs"], inGreek({ columns: 48 }));
    expect(greek.out).toContain("  σύνολο   ξόδεψε 900 tokens παραπάνω\n");
    // There is no room for a table, so each number stands below the change with its name.
    expect(greek.out).toMatch(/\ncand-short · Κρατά και τον κλάδο\n {4}ξόδεψε 900 tokens\n/);
    for (const line of greek.out.split("\n")) expect(cells(line)).toBeLessThanOrEqual(48);
    for (const limit of ["0", "201", "x"])
      expect((await shop.cli(["evolve", "costs", "--limit", limit])).exit).toBe(2);
  });

  it("stops after a bad month, says so in the first place where somebody looks, and goes on with their word", async () => {
    pass(31);
    await expect(changes.propose("cand-two", "rule.two", ruleOf("Δύο"))).rejects.toMatchObject({
      code: "ERR_MONTH_NEGATIVE",
    });
    const home = await shop.cli(["evolve"], inGreek());
    expect(home.out).toContain("! Καμία νέα δοκιμή δεν ξεκινά μόνη της");
    expect(home.out).toContain("evolve go-on");
    const seen = await shop.cli(["evolve", "costs"]);
    expect(seen.out).toContain("! No new trial begins by itself");
    expect(seen.out).not.toContain("The first month ends");
    // A person reads all of it on a small terminal too, also in colors, which take no room.
    const told = await costs();
    for (const language of ["el", "en"] as const)
      for (const columns of [48, 80]) {
        const around = language === "el" ? inGreek({ columns }) : { columns };
        const painted = accountsText(told, [], language, inColors(columns));
        const plain = stripVTControlCharacters(painted);
        expect(painted).not.toBe(plain);
        for (const shown of [plain, (await shop.cli(["evolve", "costs"], around)).out]) {
          for (const line of shown.split("\n")) expect(cells(line)).toBeLessThanOrEqual(columns);
          expect(shown).not.toContain("…");
        }
      }
    // The month of the kernel begins at midnight in UTC, and at this moment it is still the day before in New York.
    const { since_last_costs } = await costs();
    const first = since_last_costs?.from_utc.slice(0, 10);
    expect(first).toMatch(/^\d{4}-\d\d-01$/);
    for (const zone of ["America/New_York", "Pacific/Auckland"]) {
      vi.stubEnv("TZ", zone);
      expect((await shop.cli(["evolve", "costs"])).out).toContain(`Since ${first}, the last month`);
    }
    vi.stubEnv("TZ", undefined);
    // One case.
    const one = await shop.cli(["evolve", "go-on", "case-cand-two", "--yes"], inGreek());
    expect(one.out).toBe("✓ Μπορεί να ξεκινήσει μία δοκιμή για case-cand-two.\n");
    await changes.propose("cand-two", "rule.two", ruleOf("Δύο"));
    const three = () => changes.propose("cand-three", "rule.three", ruleOf("Τρία"));
    await expect(three()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
    const wrong = await shop.cli(["evolve", "go-on", "δύο λέξεις", "--yes"]);
    expect([wrong.exit, wrong.out]).toEqual([2, ""]);
    // Everything.
    const all = await shop.cli(["evolve", "go-on", "--yes"]);
    expect(all.out).toContain("✓ The harness may try again.");
    await three();
    expect(await costs()).toMatchObject({ pause: null, last_30_days: { spent: { tokens: 0 } } });
    expect((await shop.cli(["evolve"])).out).not.toContain("No new trial");
  });

  it("goes on with their word also when nobody can read any more why it waits", async () => {
    await compares("run-again", 90);
    pass(62);
    const four = () => changes.propose("cand-four", "rule.four", ruleOf("Τέσσερα"));
    await expect(four()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
    changes.damage("owner", "UPDATE economy_pauses SET month_json = '{' WHERE ended_by IS NOT ?");
    await expect(four()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
    expect(await costs()).toMatchObject({ pause: { month: null } });
    for (const command of [["evolve"], ["evolve", "costs"]])
      expect((await shop.cli(command)).out).toContain("! No new trial begins by itself");
    const doctor = (await shop.cli(["doctor", "--no-servers"])).out.replace(/\s+/g, " ");
    expect(doctor).toMatch(
      /! Its own parts the harness: the record of the pause .* `evolve go-on`/,
    );
    const all = await shop.cli(["evolve", "go-on", "--yes"]);
    expect([all.exit, all.out]).toEqual([0, expect.stringContaining("may try again")]);
    await four();
    expect((await shop.cli(["doctor", "--no-servers"])).out).toMatch(/Its own parts +in order/);
  });

  it("goes on only with a yes, and where nobody sits only with --yes", async () => {
    await compares("run-asked", 90);
    pass(93);
    const five = () => changes.propose("cand-five", "rule.five", ruleOf("Πέντε"));
    const stillWaits = async () => {
      expect(await costs()).toMatchObject({ pause: { began_at: expect.any(String) } });
      await expect(five()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
    };
    await expect(five()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
    const everything = ["evolve", "go-on"];
    const oneCase = [...everything, "case-cand-five"];

    // Nobody sits here, so it says what would happen and what is missing.
    for (const [words, what] of [
      [everything, "What was spent until now does not count any more."],
      [oneCase, "The next trial for case-cand-five may begin, once"],
    ] as const) {
      const alone = await shop.cli(words);
      expect([alone.exit, alone.out]).toEqual([3, ""]);
      expect(alone.err.replace(/\s+/g, " ")).toContain(what);
      expect(alone.err).toContain("--yes");
      await stillWaits();
    }
    for (const [words, question] of [
      [everything, "Let it try again?"],
      [oneCase, "Let this one trial begin?"],
    ] as const) {
      const no = await shop.cli(words, answers([question, "n"]));
      expect([no.exit, no.out]).toEqual([3, ""]);
      expect(no.err).toContain("nothing was changed");
      await stillWaits();
    }

    const one = await shop.cli(
      oneCase,
      inGreek(answers(["Να ξεκινήσει αυτή η μία δοκιμή;", "ναι"])),
    );
    expect(one.exit, one.err).toBe(0);
    expect(one.out).toContain("✓ Μπορεί να ξεκινήσει μία δοκιμή για case-cand-five.\n");
    await five();
    expect(await costs()).toMatchObject({ pause: { began_at: expect.any(String) } });
    const all = await shop.cli(everything, inGreek(answers(["Να ξαναδοκιμάσει;", "ναι"])));
    expect(all.exit, all.err).toBe(0);
    expect(all.out).toContain("✓ Μπορεί να ξαναδοκιμάσει.");
    expect(await costs()).toMatchObject({ pause: null });
    // Nothing waits any more, so nobody is asked.
    const none = await shop.cli(everything);
    expect([none.exit, none.out]).toEqual([0, expect.stringContaining("It was not waiting")]);
  });

  it("does not look free when nobody knows the price", async () => {
    shop.limits({ day: { max_cost_usd: null }, month: { max_cost_usd: null } });
    await compares("run-elsewhere", 10, null);
    expect(await costs()).toMatchObject({
      last_30_days: { spent: { tokens: 10, cost_usd: 0, is_cost_known: false } },
    });
    const seen = await shop.cli(["evolve", "costs"]);
    expect(seen.out).toMatch(/ spent +10 tokens, price not known\n +saved +0 tokens\n/);
    const greek = await shop.cli(["evolve", "costs"], inGreek({ columns: 48 }));
    expect(greek.out).toMatch(/ ξόδεψε +10 tokens, άγνωστη τιμή\n/);
    for (const line of greek.out.split("\n")) expect(cells(line)).toBeLessThanOrEqual(48);
  });
});
