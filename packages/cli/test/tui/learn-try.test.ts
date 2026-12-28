/**
 * A lesson that is tried while the person sits before the screen (plan §9.2, §14): the finished task is told first, the try says what it does,
 * and whatever the person does next ends it at once. The real program in a pseudo terminal, with a real kernel and a played model.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { TERMINAL_FILE } from "../../src/tui/settings.ts";
import {
  copiesOf,
  IN_ENGLISH,
  IN_GREEK,
  inGit,
  THINKS,
  wentWrong,
  YES,
} from "../support/lessons.ts";
import { Thinking } from "../support/two-models.ts";
import { Workshop } from "../support/workshop.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
const MOST = 40_000;
let shop: Workshop;
let at: Terminal;
let asked: () => number;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await at.close();
  await shop.close();
  await closeReplays();
});

const TOLD = {
  "in Greek": {
    heard: "Κρατάω τη διόρθωσή σου ως μάθημα:",
    stopped: "Η δοκιμή σταμάτησε και δεν γράφτηκε τίποτα.",
    later: "/learn 'Χρησιμοποίησε pnpm, όχι npm.'",
  },
  "in English": {
    heard: "I take your correction as a lesson:",
    stopped: "The try was stopped, and nothing was written.",
    later: "/learn 'Use yarn, not npm.'",
  },
} as const;

/** The person corrects the first task on the screen, and the first try of the lesson hangs in its model. */
async function tries(
  { correction, name, env }: typeof IN_GREEK | typeof IN_ENGLISH,
  next = "Εδώ είμαι.",
) {
  await wentWrong(shop, { sleep: new Thinking().sleep });
  const { player } = await shop.modelSays([YES, THINKS, says(text(next))]);
  asked = () => player.requests.length;
  const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 10 });
  at = new Terminal(shop, { words: ["tui", "--session", sessions[0]?.session_id ?? ""], env });
  await at.sees("Έγινε.", MOST);
  at.type(correction, KEY.enter);
  await at.sees("Εντάξει.", MOST);
  await at.sees(TOLD[name].heard, MOST);
  // The try has asked its model, so the next answer is for whoever comes after it.
  while (player.requests.length < 2) await new Promise((done) => setTimeout(done, 20));
}

describe("a lesson that is tried while the person sits there", () => {
  for (const language of [IN_GREEK, IN_ENGLISH]) {
    it(`${language.name}: the next words are a new task at once, and the try has ended`, async () => {
      await tries(language);
      at.save(`learn-tries-${language.lesson}`);
      at.type("Είσαι εδώ;", KEY.enter);
      await at.sees("Εδώ είμαι.", MOST);
      await at.sees(TOLD[language.name].stopped);
      await at.sees(TOLD[language.name].later);
      at.save(`learn-new-task-${language.lesson}`);
      const { runs } = await shop.at.owner.call("run.list", { limit: 1 });
      const last = await shop.at.owner.call("run.get", { run_id: runs[0]?.run_id ?? "" });
      expect(last.contract.goal).toBe("Είσαι εδώ;");
      expect(copiesOf(shop)).toEqual([]);
    });
  }

  it("Esc ends the try and nothing else, and the screen is as before", async () => {
    await tries(IN_GREEK);
    at.type(KEY.esc);
    await at.sees(TOLD["in Greek"].stopped, MOST);
    expect(inGit(shop)).toEqual([]);
    at.type("Είσαι εδώ;", KEY.enter);
    await at.sees("Εδώ είμαι.", MOST);
  });

  it("a guess of the next words waits for the try, and does not end it", async () => {
    writeFileSync(join(shop.at.home, TERMINAL_FILE), '{"guess":true}');
    await tries(IN_GREEK, "Τρέξε τα τεστ");
    await new Promise((done) => setTimeout(done, 500));
    expect(asked()).toBe(2);
    await at.seesNot(TOLD["in Greek"].stopped);
    at.type(KEY.esc);
    await at.sees(TOLD["in Greek"].stopped, MOST);
    // Whoever presses a key has gone on, so no guess is asked for any more.
    await new Promise((done) => setTimeout(done, 500));
    expect(asked()).toBe(2);
  });

  it("whoever leaves in the middle of a try leaves, and nothing of it stays", async () => {
    await tries(IN_GREEK);
    at.type("/quit", KEY.enter);
    expect((await at.ended).code).toBe(0);
    expect(copiesOf(shop)).toEqual([]);
    expect(inGit(shop)).toEqual([]);
  });
});
