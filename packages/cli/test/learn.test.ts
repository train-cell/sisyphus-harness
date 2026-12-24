/** `learn`, `learn on` and `learn off`, `learn yes` and the look after each run, in a real kernel, with a played model (plan §9.2, H12). */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { learningFlagRows } from "@harness/runtime";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { LEARNING_FLAGS } from "../src/work/flags.ts";
import { allow } from "./support/stand-ins.ts";
import type { Said } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
/** The notes of a test are those written after it began: one kernel serves every test of this file. */
let startedAt = "";
beforeEach(async () => {
  startedAt = new Date().toISOString();
  await resetSwitches();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The value of one flag for every model, as `flags --json` shows it. */
async function flagValue(flag_id: string): Promise<unknown> {
  const listed = await shop.cli(["flags", "--json"]);
  const found = (listed.json() as { flags: { flag_id: string; value: unknown }[] }).flags.find(
    (row) => row.flag_id === flag_id,
  );
  return found?.value;
}

/** Every test starts with learning off, as a fresh profile does. */
async function resetSwitches(): Promise<void> {
  for (const flag_id of ["learning.corrections", "learning.experience"]) {
    expect((await shop.cli(["flags", "set", flag_id, "off"])).exit).toBe(0);
  }
  expect((await shop.cli(["learn", "off"])).exit).toBe(0);
}

/**
 * A run in which the person says yes to each command it asks for, at another terminal, as the approval tests do. The run
 * waits for that answer, so a command that is asked about is run only when it is allowed.
 */
async function runWithYes(words: readonly string[]): Promise<Said> {
  let finished = false;
  const going = shop.cli([...words, "--wait-minutes", "2"]).finally(() => {
    finished = true;
  });
  while (!finished) {
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    const [first] = questions;
    if (first === undefined) await new Promise((done) => setTimeout(done, 50));
    else await allow(shop, first.short_code);
  }
  return going;
}

/** A conversation of two runs: the first installs with npm, the person says to use pnpm, and the second run does that. */
async function correctedConversation(): Promise<Said> {
  await shop.scene([bash("npm install"), says(text("Έγινε."))]);
  const first = await runWithYes(["run", "Εγκατάστησε τις εξαρτήσεις.", "--json"]);
  expect(first.exit).toBe(0);
  await shop.modelSays([bash("pnpm install"), says(text("Έγινε."))]);
  const second = await runWithYes(["run", "Όχι, βάλε pnpm αντί για npm.", "--continue"]);
  expect(second.exit).toBe(0);
  return second;
}

/** The codes that the learner writes to the record (runtime `learned.ts`). Other notes of the record are not the learner's. */
const LEARNER_CODES = [
  "unclear_correction",
  "nothing_to_learn",
  "no_clean_example",
  "already_known",
  "already_waiting",
  "your_file_says_it",
  "your_file_says_the_opposite",
  "switched_off",
  "works_without_it",
  "does_not_help",
  "learning_failed",
  "no_room",
  "lesson_not_tried",
  "computer_busy",
  "budget_is_out",
  "proposed",
];

/** The codes of the notes that the learner has written to the record. */
async function learningNotes(): Promise<string[]> {
  const records = await shop.at.system.call("ledger.query_telemetry", {
    since_utc: startedAt,
    limit: 500,
  });
  return records
    .map((record) => record.failure_class ?? "")
    .filter((code) => LEARNER_CODES.includes(code) || code.startsWith("not_reusable_"));
}

/** The runs of a trial, with origin `replay`, that the kernel has since this test began. */
async function replayRuns(): Promise<{ run_id: string; origin_id: string; session_id: string }[]> {
  const { runs } = await shop.at.owner.call("run.list", { origin_id: "replay", limit: 500 });
  return runs.filter((run) => run.created_at >= startedAt);
}

describe("learn on and learn off", () => {
  it("are off at the beginning; on sets both flags and new parts, off clears them again", async () => {
    expect((await shop.cli(["learn", "--json"])).json()).toMatchObject({
      on: false,
      new_parts: false,
    });
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    expect((await shop.cli(["learn", "--json"])).json()).toMatchObject({
      on: true,
      new_parts: true,
    });
    expect(await flagValue("learning.corrections")).toBe(true);
    expect(await flagValue("learning.experience")).toBe(true);
    expect((await shop.cli(["learn", "off"])).exit).toBe(0);
    expect((await shop.cli(["learn", "--json"])).json()).toMatchObject({
      on: false,
      new_parts: false,
    });
    expect(await flagValue("learning.corrections")).toBe(false);
  });

  it("leave the changes of parts that are in use as they are", async () => {
    const before = await shop.at.owner.call("guards.killswitch_status", {});
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    expect((await shop.cli(["learn", "off"])).exit).toBe(0);
    const after = await shop.at.owner.call("guards.killswitch_status", {});
    expect(after.evolution_enabled).toBe(before.evolution_enabled);
    expect(after.growth_enabled).toBe(false);
  });
});

describe("the flags of learning", () => {
  it("are the flags that the runtime keeps for learning, no more and no less", () => {
    const runtime = learningFlagRows("2026-01-01T00:00:00.000Z").map(({ flag_id }) => flag_id);
    expect(LEARNING_FLAGS.map(({ flag_id }) => flag_id).sort()).toEqual(runtime.sort());
  });

  it("are listed, off at the beginning, and switch on and off", async () => {
    for (const flag_id of ["learning.corrections", "learning.experience"]) {
      expect(await flagValue(flag_id)).toBe(false);
      expect((await shop.cli(["flags", "set", flag_id, "on"])).exit).toBe(0);
      expect(await flagValue(flag_id)).toBe(true);
      expect((await shop.cli(["flags", "set", flag_id, "off"])).exit).toBe(0);
      expect(await flagValue(flag_id)).toBe(false);
    }
  });
});

describe("a correction in a real conversation", () => {
  it("is not looked at while the flag is off: no line, and no note in the record", async () => {
    const after = await correctedConversation();
    expect(after.err).not.toContain("ERR_LEARN_ROOM");
    expect(await learningNotes()).toEqual([]);
  });

  it("says why no lesson is written when the owner has not switched new parts on", async () => {
    expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
    await correctedConversation();
    expect(await learningNotes()).toEqual(["switched_off"]);
  });

  it("with new parts on, the first try runs without the lesson and the second with it, and a proposal waits", async () => {
    expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    const { model } = await trialConversation();
    // Both tries are runs of their own in the kernel, with origin replay: the person's conversation does not have them.
    expect(await replayRuns()).toHaveLength(2);
    const withLesson = model.player.requests.map(({ request }) =>
      systemTextOf(request.messages).includes(LESSON_IN_PROMPT),
    );
    expect(withLesson).toEqual([false, false, false, true, true]);
    expect(await learningNotes()).toEqual(["proposed"]);
  });
});

describe("learn and learn yes", () => {
  it("learn FOCUS says what came of the correction it names", async () => {
    await trialConversation();
    const told = await shop.cli(["learn", "pnpm"]);
    expect(told.exit).toBe(0);
    expect(told.out).toMatch(/The same proposal waits already|Η ίδια πρόταση περιμένει ήδη/);
  });

  it("yes is refused while the store has no promotion in this build", async () => {
    const yes = await shop.cli(["learn", "yes", "rule.learned-x", "0".repeat(64)]);
    expect(yes.exit).not.toBe(0);
  });
});

/** As `correctedConversation`, and the first try of the lesson has its own turns: it asks for pnpm too, and nobody can allow it. */
async function trialConversation(
  beforeCorrection: () => void = () => undefined,
): Promise<{ model: ReplayServer; second: Said }> {
  expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
  await shop.scene([bash("npm install"), says(text("Έγινε."))]);
  const first = await runWithYes(["run", "Εγκατάστησε τις εξαρτήσεις.", "--json"]);
  expect(first.exit).toBe(0);
  beforeCorrection();
  // The correction, then the first try (no lesson: it runs npm), then the second (with the lesson: it runs pnpm).
  const model = await shop.modelSays([
    says(text("Εντάξει.")),
    bash("npm install"),
    says(text("Έγινε.")),
    { ...bash("pnpm install"), when: { contains: LESSON_IN_PROMPT } },
    says(text("Έγινε.")),
  ]);
  const second = await runWithYes(["run", "Όχι, βάλε pnpm αντί για npm.", "--continue"]);
  expect(second.exit).toBe(0);
  return { model, second };
}

/** Only the second try has it: a rule that the run reads is written in the system prompt. */
const LESSON_IN_PROMPT = "pnpm";

const systemTextOf = (messages: readonly { role: string; text: string }[]): string =>
  messages
    .filter(({ role }) => role === "system")
    .map(({ text }) => text)
    .join("\n");

/** The runs that a person started, of the whole kernel. */
async function personRuns(): Promise<{ run_id: string; session_id: string }[]> {
  const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 500 });
  return runs;
}

describe("a try of a lesson is a run of its own", () => {
  it("has origin replay, is in a conversation that is not the person's, and the person's runs do not have it", async () => {
    expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    await trialConversation();
    await trialConversation();
    const [trial] = await replayRuns();
    expect(trial?.origin_id).toBe("replay");
    const session = await shop.at.system.call("ledger.session_get", {
      session_id: trial?.session_id ?? "",
    });
    expect(session.surface).toBe("eval");
    const mine = (await personRuns()).map((run) => run.session_id);
    expect(mine).not.toContain(trial?.session_id);
  });

  it("refuses the command that nobody can allow, in both tries, and the record marks it as a refusal for want of a yes", async () => {
    await trialConversation();
    const runs = await replayRuns();
    expect(runs).toHaveLength(2);
    for (const { run_id } of runs) {
      const { events } = await shop.at.system.call("run.events", {
        run_id,
        after_seq: 0,
        limit: 500,
      });
      const refused = events.filter(
        (event) => event.event_type === "tool_result" && event.payload.code === "ERR_NOBODY_TO_ASK",
      );
      expect(refused.length).toBeGreaterThan(0);
    }
  });

  it("leaves no copy of the project behind after the try", async () => {
    await trialConversation();
    expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
  });

  it("does not take part in --continue: it goes on with the run of the person", async () => {
    await trialConversation();
    const before = await personRuns();
    await shop.modelSays([says(text("Ναι."))]);
    const more = await runWithYes(["run", "Συνέχισε.", "--continue"]);
    expect(more.exit).toBe(0);
    const after = await personRuns();
    expect(after.length).toBe(before.length + 1);
    expect(after[0]?.session_id).toBe(before[0]?.session_id);
  });

  it("says in one sentence that a project without a commit has no copy to try in", async () => {
    const { second } = await trialConversation(() =>
      rmSync(join(shop.root, ".git"), { recursive: true, force: true }),
    );
    expect(second.err).toMatch(/no commit in git to copy|δεν έχει commit στο git/);
    expect(second.err).toContain("error: ERR_LEARN_ROOM");
  });
});
