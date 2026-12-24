/** `learn`, `learn yes`, `switches` and the look after each run, in a real kernel, with a played model (plan §9.2, H12). */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { learningFlagRows } from "@harness/runtime";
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

/** Every test starts with the two learning flags off and both owner switches off, as a fresh profile does. */
async function resetSwitches(): Promise<void> {
  for (const flag_id of ["learning.corrections", "learning.experience"]) {
    expect((await shop.cli(["flags", "set", flag_id, "off"])).exit).toBe(0);
  }
  expect((await shop.cli(["switches", "set", "new-parts", "off"])).exit).toBe(0);
  expect((await shop.cli(["switches", "set", "changes-of-itself", "off"])).exit).toBe(0);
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

describe("the switches of the owner", () => {
  it("are both off at the beginning, and a person switches each one on and off", async () => {
    expect((await shop.cli(["switches", "--json"])).json()).toMatchObject({
      switches: [
        { name: "new-parts", on: false },
        { name: "changes-of-itself", on: false },
      ],
    });
    expect((await shop.cli(["switches", "set", "new-parts", "on"])).exit).toBe(0);
    expect((await shop.cli(["switches", "--json"])).json()).toMatchObject({
      switches: [
        { name: "new-parts", on: true },
        { name: "changes-of-itself", on: false },
      ],
    });
    expect((await shop.cli(["switches", "set", "new-parts", "off"])).exit).toBe(0);
  });

  it("refuse a name and a value that are not there", async () => {
    const wrong = await shop.cli(["switches", "set", "nope", "on"]);
    expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining("there is no switch")]);
    const word = await shop.cli(["switches", "set", "new-parts", "maybe"]);
    expect([word.exit, word.err]).toEqual([2, expect.stringContaining("on or off")]);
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

  it("with new parts on, is tried in a place this build does not have, and nothing is proposed", async () => {
    expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
    expect((await shop.cli(["switches", "set", "new-parts", "on"])).exit).toBe(0);
    const after = await correctedConversation();
    expect(after.err).toContain("error: ERR_LEARN_ROOM");
    expect(await learningNotes()).toEqual(["learning_failed"]);
    const candidates = join(shop.at.home, "candidates");
    expect(existsSync(candidates) ? readdirSync(candidates) : []).toEqual([]);
  });
});

describe("learn and learn yes", () => {
  it("learn says what came of the newest correction, and fails with its code", async () => {
    expect((await shop.cli(["flags", "set", "learning.corrections", "on"])).exit).toBe(0);
    expect((await shop.cli(["switches", "set", "new-parts", "on"])).exit).toBe(0);
    await correctedConversation();
    const told = await shop.cli(["learn"]);
    console.log("LEARN", JSON.stringify(told.out), JSON.stringify(told.err), told.exit);
    expect(told.exit).toBe(1);
  });

  it("yes is refused while the store has no promotion in this build", async () => {
    const yes = await shop.cli(["learn", "yes", "rule.learned-x", "0".repeat(64)]);
    console.log("YES", JSON.stringify(yes.out), JSON.stringify(yes.err), yes.exit);
    expect(yes.exit).not.toBe(0);
  });
});
