/** `learn`, `learn on` and `learn off`, `learn FOCUS` and the look after each task, in a real kernel, with a played model (plan §9.2, H12). */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BRAND, type EvolutionAccounts } from "@harness/protocol";
import { LEARNING_FLAGS as RUNTIME_FLAGS } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { LEARNING_FLAGS } from "../src/work/flags.ts";
import { startRun } from "./support/cut-off.ts";
import {
  corrects,
  flat,
  IN_GREEK,
  INSTALL,
  LANGUAGES,
  notesOf,
  runWithYes,
  triesOf,
  WITHOUT,
  wentWrong,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { allow } from "./support/stand-ins.ts";
import type { Said } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

/** Each test has a kernel of its own, so everything is off at its beginning, as in a fresh profile. */
let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

const [CORRECTIONS, EXPERIENCE] = ["learning.corrections", "learning.experience"];

/** The value of one flag for every model, as `flags --json` shows it. */
async function flagValue(flag_id: string): Promise<unknown> {
  const listed = await shop.cli(["flags", "--json"]);
  const { flags } = listed.json() as { flags: { flag_id: string; value: unknown }[] };
  return flags.find((row) => row.flag_id === flag_id)?.value;
}

const switches = () => shop.at.owner.call("guards.killswitch_status", {});

const SAID = {
  "in Greek": {
    off: `Η μάθηση είναι κλειστή. Άνοιξέ τη με: ${BRAND.command} learn on`,
    on: "Η μάθηση είναι ανοιχτή.",
    also: `Οι δύο τελευταίοι μετρούν και για το ${BRAND.command} evolve, αν είναι ανοιχτό.`,
    change: "Για μάθημα που αλλάζει κάτι που ισχύει ήδη:",
    stays: `Όσα έχουν το ναι σου μένουν σε χρήση. Τα παίρνει πίσω το ${BRAND.command} undo.`,
    open: `Ο πυρήνας αφήνει ακόμη το ${BRAND.command} evolve να αλλάζει κομμάτια. Κλείνει με:`,
    already: "Η ίδια πρόταση περιμένει ήδη.",
    didNotHelp: "Σε μία δοκιμή με το μάθημα πήγε πάλι λάθος, οπότε δεν έγραψα τίποτα.",
    room: "αυτό το έργο δεν έχει commit στο git για να αντιγραφεί",
    budget:
      "Ο προϋπολογισμός της ημέρας ή του μήνα έχει εξαντληθεί, οπότε η δοκιμή δεν έτρεξε και δεν προτάθηκε τίποτα.",
    paused:
      "Η δοκιμή είναι σε παύση, γιατί ο υπολογιστής δεν έχει χώρο γι' αυτήν τώρα: δεν δοκιμάστηκε τίποτα και δεν προτείνεται τίποτα.",
    first: "Η μάθηση είναι τώρα κλειστή, και το ναι ισχύει μόνο όταν είναι ανοιχτή. Πρώτα:",
  },
  "in English": {
    off: `Learning is off. Turn it on with: ${BRAND.command} learn on`,
    on: "Learning is on.",
    also: `The last two switches count for ${BRAND.command} evolve too, if that is on.`,
    change: "For a lesson that changes what is in use already:",
    stays: `What you said yes to stays in use. ${BRAND.command} undo takes it back.`,
    open: `The kernel still lets ${BRAND.command} evolve make or change parts. To close that too:`,
    already: "The same proposal waits already.",
    didNotHelp: "In one try with the lesson it went wrong again, so I wrote nothing.",
    room: "this project has no commit in git to copy",
    budget:
      "The budget of the day or of the month is used up, so the trial did not run and nothing was proposed.",
    paused:
      "The trial is paused, because the computer has no room for it now: nothing was tried and nothing is proposed.",
    first: "Learning is off now, and a yes counts only while it is on. First:",
  },
} as const;

describe("learn on and learn off", () => {
  for (const { name, env } of LANGUAGES) {
    it(`${name}: say how it stands, what else they switch, and what stays`, async () => {
      const says = SAID[name];
      const learn = async (...words: string[]) =>
        (await shop.cli(["learn", ...words], { env: { ...shop.env, ...env } })).out;
      expect(await learn()).toContain(says.off);
      const on = await learn("on");
      expect(on).toContain(says.on);
      expect(on).toContain(says.also);
      expect(on).not.toContain(says.change);
      expect(await learn()).toContain(says.on);
      const off = await learn("off");
      expect(off).toContain(says.off);
      expect(off).toContain(says.stays);
      expect(off).toContain(`${says.open}\n  ${BRAND.command} evolve off`);
      for (const line of `${on}\n${off}`.split("\n")) expect([...line].length).toBeLessThan(81);
      if (name === "in Greek") {
        // The names of the flags are for `flags set`. Everything else is in the language of the person.
        const words = `${on}\n${off}`.replace(
          new RegExp(`\\((?:learning|skills)\\.\\w+\\)|${BRAND.command}( [\\w.-]+)*|skill`, "g"),
          "",
        );
        expect(words).not.toMatch(/[a-z]{3,}/i);
      }
    });
  }

  it("learn on lets a lesson change what is in use as well as make a new part, and learn off takes only its two flags", async () => {
    expect((await shop.cli(["learn", "--json"])).json()).toMatchObject({ on: false });
    expect((await shop.cli(["learn", "on", "--json"])).json()).toMatchObject({
      ...{ on: true, new_parts: true, changes: true },
    });
    expect([await flagValue(CORRECTIONS), await flagValue(EXPERIENCE)]).toEqual([true, true]);
    expect((await shop.cli(["learn", "off", "--json"])).json()).toMatchObject({ on: false });
    expect([await flagValue(CORRECTIONS), await flagValue(EXPERIENCE)]).toEqual([false, false]);
    expect(await switches()).toMatchObject({ growth_enabled: true, evolution_enabled: true });
    // The engine stays off: it has flags of its own.
    expect(await flagValue("evolve.propose")).toBe(false);
  });

  for (const { name, env } of LANGUAGES) {
    it(`${name}: who has closed the switch for changes reads what a lesson cannot do, and what opens it`, async () => {
      await shop.cli(["learn", "on"]);
      const closes = { command_id: "closes-changes", evolution_enabled: false };
      await shop.at.owner.call("guards.set_killswitch", closes);
      const { out } = await shop.cli(["learn"], { env: { ...shop.env, ...env } });
      expect(out).toContain(SAID[name].on);
      expect(out).toContain(`${SAID[name].change}\n  ${BRAND.command} learn on`);
      expect(await switches()).toMatchObject({ evolution_enabled: false });
      await shop.cli(["learn", "on"]);
      expect(await switches()).toMatchObject({ evolution_enabled: true });
    });
  }

  it("learn off leaves the engine on that the person has switched on by its own name", async () => {
    expect((await shop.cli(["evolve", "on"])).exit).toBe(0);
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    const before = await switches();
    expect((await shop.cli(["learn", "off"])).exit).toBe(0);
    expect(await switches()).toEqual(before);
    expect(before).toMatchObject({ growth_enabled: true, evolution_enabled: true });
    expect(await flagValue("evolve.propose")).toBe(true);
  });
});

describe("the flags of learning", () => {
  it("are the flags that the runtime keeps for learning, no more and no less", () => {
    const runtime = Object.values(RUNTIME_FLAGS).map(({ flag_id }): string => flag_id);
    expect(LEARNING_FLAGS.map(({ flag_id }) => flag_id).sort()).toEqual(runtime.sort());
  });

  it("are listed, off at the beginning, and switch on and off", async () => {
    for (const flag_id of [CORRECTIONS, EXPERIENCE]) {
      expect(await flagValue(flag_id)).toBe(false);
      expect((await shop.cli(["flags", "set", flag_id, "on"])).exit).toBe(0);
      expect(await flagValue(flag_id)).toBe(true);
      expect((await shop.cli(["flags", "set", flag_id, "off"])).exit).toBe(0);
      expect(await flagValue(flag_id)).toBe(false);
    }
  });
});

/** A first task that was done with npm, while learning is as the test has left it. */
async function firstTask(): Promise<void> {
  await shop.scene([...WITHOUT]);
  expect((await runWithYes(shop, ["run", INSTALL, "--json"])).exit).toBe(0);
}

describe("a correction in a real conversation", () => {
  it("is not looked at while the flag is off: no line, no try, and no note in the record", async () => {
    await firstTask();
    const { said } = await corrects(shop, IN_GREEK);
    expect(said.exit).toBe(0);
    expect(said.err).not.toMatch(/μάθημα|ERR_/);
    expect(await notesOf(shop)).toEqual([]);
    expect(await triesOf(shop)).toEqual([]);
  });

  it("is not looked at after a task with every switch off, although learning is on", async () => {
    await wentWrong(shop);
    const { model, said } = await corrects(shop, IN_GREEK, ["--all-off"]);
    expect([said.exit, model.player.requests.length], said.err).toEqual([0, 1]);
    expect(said.err).not.toMatch(/μάθημα|ERR_/);
    expect(await notesOf(shop)).toEqual([]);
    expect(await triesOf(shop)).toEqual([]);
  });

  it("says why no lesson is written when the owner has not switched new parts on", async () => {
    expect((await shop.cli(["flags", "set", CORRECTIONS, "on"])).exit).toBe(0);
    await firstTask();
    const { said } = await corrects(shop, IN_GREEK);
    expect(said.err).toContain("Δεν μου έχεις επιτρέψει να γράφω κανόνες");
    expect(await notesOf(shop)).toEqual(["switched_off"]);
    expect(await triesOf(shop)).toEqual([]);
  });

  it("with new parts on, the first try runs without the lesson and the second with it, and a proposal waits", async () => {
    await wentWrong(shop);
    const { model, said } = await corrects(shop, IN_GREEK);
    expect(await triesOf(shop)).toHaveLength(2);
    const withLesson = model.player.requests.map(({ request }) =>
      request.messages.some((one) => one.role === "system" && one.text.includes("pnpm")),
    );
    expect(withLesson).toEqual([false, false, false, true, true]);
    // Nobody sits at a try, so the command was chosen there and did not run. The person has to know that before they say yes (D47).
    expect(flat(said)).toContain(
      "Αυτό το διάλεξε στη δοκιμή και δεν έτρεξε, γιατί κανείς δεν το επέτρεψε: pnpm install",
    );
    expect(flat(said)).toContain("τίποτα δεν ισχύει πριν από το ναι σου");
    expect(flat(said)).toContain("ένδειξη, όχι απόδειξη");
    expect(await notesOf(shop)).toEqual(["proposed"]);
    // What the two tries have used is shown, and no month counts it (plan §10.5, D41).
    const told = (await shop.cli(["evolve", "costs", "--json"])).json() as EvolutionAccounts;
    expect(told.lessons.last_30_days.tokens).toBeGreaterThan(0);
    expect(told.last_30_days.spent.tokens).toBe(0);
  });

  for (const language of LANGUAGES) {
    it(`${language.name}: when the second try does not help, nothing waits, and the sentence says why`, async () => {
      await wentWrong(shop);
      // The second try runs npm again, so the lesson did not change what the model does.
      await shop.modelSays([YES, ...WITHOUT, ...WITHOUT]);
      const said = await runWithYes(shop, ["run", language.correction, "--continue"]);
      expect(flat(said)).toContain(SAID[language.name].didNotHelp);
      expect(flat(said)).not.toMatch(/learn yes/);
      expect(await notesOf(shop)).toEqual(["does_not_help"]);
    });
  }
});

describe("a try of a lesson is a run of its own", () => {
  it("has origin replay, is in a conversation that is not the person's, and asks nobody", async () => {
    await wentWrong(shop);
    await corrects(shop, IN_GREEK);
    const tries = await triesOf(shop);
    expect(tries).toHaveLength(2);
    const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 500 });
    const mine = runs.map(({ session_id }) => session_id);
    for (const { run_id, session_id } of tries) {
      const session = await shop.at.system.call("ledger.session_get", { session_id });
      expect(session.surface).toBe("eval");
      expect(mine).not.toContain(session_id);
      const asked = { run_id, after_seq: 0, limit: 500 };
      const { events } = await shop.at.system.call("run.events", asked);
      const refused = events.filter(({ payload }) => payload.code === "ERR_NOBODY_TO_ASK");
      expect(refused.length).toBeGreaterThan(0);
    }
  });

  it("does not take part in --continue: it goes on with the run of the person", async () => {
    await wentWrong(shop);
    await corrects(shop, IN_GREEK);
    await shop.modelSays([says(text("Ναι."))]);
    expect((await runWithYes(shop, ["run", "Συνέχισε.", "--continue"])).exit).toBe(0);
    const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 500 });
    expect(runs).toHaveLength(3);
    expect(new Set(runs.map(({ session_id }) => session_id)).size).toBe(1);
  });

  for (const { name, correction } of LANGUAGES) {
    it(`${name}: says in one sentence that a project without a commit has no copy to try in`, async () => {
      await wentWrong(shop);
      rmSync(join(shop.root, ".git"), { recursive: true, force: true });
      await shop.modelSays([YES]);
      const said = await runWithYes(shop, ["run", correction, "--continue"]);
      expect(flat(said)).toContain(SAID[name].room);
      // The sentence says it, so no code is there to puzzle over, and nobody is told of a try that cannot be.
      expect(said.err).not.toMatch(/ERR_|Ctrl-C/);
    });
  }
});

describe("learn FOCUS", () => {
  it("ends with exit code 1 and the way when nothing went against the rule", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await runWithYes(shop, ["run", "What is this?"])).exit).toBe(0);
    const said = await shop.cli(["learn", "use pnpm, not npm"]);
    expect([said.exit, flat(said)]).toEqual([1, expect.stringContaining("went against this")]);
    expect(flat(said)).toContain("a line in AGENTS.md of the project counts from the next task on");
    expect(await triesOf(shop)).toEqual([]);
  });

  for (const { name, correction, lesson } of LANGUAGES) {
    it(`${name}: a lesson that waits already is said with the way to say yes to it`, async () => {
      await wentWrong(shop);
      const { said } = await corrects(shop, { correction, lesson });
      const told = await shop.cli(["learn", lesson]);
      expect(told.exit).toBe(0);
      expect(told.out).toContain(SAID[name].already);
      expect(yesIn(told)).toEqual(yesIn(said));
    });

    it(`${name}: with learning off it is tried, and says that the yes needs it on`, async () => {
      await wentWrong(shop);
      expect((await shop.cli(["learn", "off"])).exit).toBe(0);
      await shop.modelSays([YES, ...WITHOUT, ...withIt(lesson)]);
      expect((await runWithYes(shop, ["run", correction, "--continue"])).exit).toBe(0);
      const told = await shop.cli(["learn", correction]);
      expect(yesIn(told)[1]).toMatch(/^[0-9a-f]{64}$/);
      expect(told.out).toContain(`${SAID[name].first}\n  ${BRAND.command} learn on`);
    });
  }
});

/** The first task and its correction are there, and only the command tries the lesson. */
async function onlyByCommand(correction: string): Promise<void> {
  await wentWrong(shop);
  expect((await shop.cli(["flags", "set", CORRECTIONS, "off"])).exit).toBe(0);
  await shop.modelSays([YES]);
  expect((await runWithYes(shop, ["run", correction, "--continue"])).exit).toBe(0);
}

describe("a learn that cannot try says why, and proposes nothing", () => {
  for (const { name, correction } of LANGUAGES) {
    it(`${name}: a budget that is used up makes no try`, async () => {
      await onlyByCommand(correction);
      shop.limits({ day: { max_tokens: 0 }, month: { max_tokens: 0 } });
      const learned = await shop.cli(["learn", correction]);
      expect(learned.exit).not.toBe(0);
      expect(flat(learned)).toContain(SAID[name].budget);
      expect(flat(learned)).not.toMatch(/learn yes/);
      expect(await notesOf(shop)).toEqual(["budget_is_out"]);
    });
  }

  /** Everything that a run asks for is allowed, once, until it has ended. */
  async function allowAll(gone: Promise<number | null>): Promise<number | null> {
    const allowed = new Set<string>();
    const answers: Promise<Said>[] = [];
    let isOver = false;
    void gone.then(() => {
      isOver = true;
    });
    while (!isOver) {
      const { questions } = await shop.at.owner.call("trust.approval_list", {});
      for (const { short_code } of questions.filter((one) => !allowed.has(one.short_code))) {
        allowed.add(short_code);
        answers.push(allow(shop, short_code));
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    await Promise.all(answers);
    return gone;
  }

  for (const { name, correction, lesson } of LANGUAGES) {
    it(`${name}: on a busy computer the try is paused, and the same learn works afterwards`, async () => {
      await onlyByCommand(correction);
      // One place in all, and a command of the person has it. The kernel begins no work that nobody waits for meanwhile.
      shop.sensors("busy");
      const mark = shop.inProject("begun");
      await shop.modelSays([bash("touch begun && sleep 20"), YES]);
      const holder = startRun(shop, "Περίμενε να τελειώσει η εντολή.", ["--continue"]);
      const ended = allowAll(holder.gone);
      for (const end = Date.now() + 60_000; !isThere(mark) && Date.now() < end; )
        await new Promise((done) => setTimeout(done, 50));
      const paused = await shop.cli(["learn", correction]);
      expect(flat(paused)).toContain(SAID[name].paused);
      expect(await notesOf(shop)).toEqual(["computer_busy"]);
      expect(await ended).toBe(0);
      // Nothing is lost: with the place free the same words are tried.
      shop.sensors("idle");
      await shop.modelSays([...WITHOUT, ...withIt(lesson)]);
      const again = await shop.cli(["learn", correction]);
      expect(again.exit).toBe(0);
      expect(flat(again)).toMatch(/learn yes /);
    });
  }
});

function isThere(path: string): boolean {
  try {
    return readFileSync(path) !== null;
  } catch {
    // intentionally ignored: the command has not begun yet
    return false;
  }
}
