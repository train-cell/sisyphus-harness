/**
 * Whose words the learner hears (plan §9.2, D61): those of the person, also when they come while a task runs, and never those of the harness,
 * of a file or of a check. The real program, kernel, queue and record. stands in: the replay server, for a real model, which costs money.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { SessionMessages } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import {
  corrects,
  flat,
  IN_ENGLISH,
  IN_GREEK,
  INSTALL,
  notesOf,
  runWithYes,
  triesOf,
  WITHOUT,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
  await shop.scene([...WITHOUT]);
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

const DONE = says(text("Έγινε."));

/** The newest run of a person, as the kernel has it. */
async function newest() {
  const { runs } = await shop.at.owner.call("run.list", { origin_id: "user", limit: 1 });
  return shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
}

describe("the learner hears", () => {
  for (const { name, correction, lesson } of [IN_GREEK, IN_ENGLISH]) {
    it(`${name}: what the person writes while the task runs, after a no to the command`, async () => {
      // The model takes the other one in the same task, and the tries are made after it.
      const other = calls(call("c2", "bash"), args({ command: `${lesson} install` }));
      await shop.modelSays([WITHOUT[0], other, YES, ...WITHOUT, ...withIt(lesson)]);
      const going = shop.cli(["run", INSTALL, "--wait-minutes", "2"]);
      const code = await shop.questionCode();
      const { run_id, session_id } = await newest();
      await new SessionMessages(shop.at.system, session_id).steer(run_id, correction);
      expect((await shop.cli(["deny", code])).exit).toBe(0);
      expect((await shop.cli(["deny", await shop.questionCode()])).exit).toBe(0);
      const said = await going;
      expect(said.exit).toBe(0);
      expect(flat(said)).toContain(`\`${lesson}\``);
      expect(yesIn(said)[1]).toMatch(/^[0-9a-f]{64}$/);
      expect(await notesOf(shop)).toEqual(["proposed"]);
    });

    it(`${name}: what the person writes after a task in which they refused the command`, async () => {
      await shop.modelSays([...WITHOUT]);
      const going = shop.cli(["run", INSTALL, "--wait-minutes", "2"]);
      expect((await shop.cli(["deny", await shop.questionCode()])).exit).toBe(0);
      expect((await going).exit).toBe(0);
      const { said } = await corrects(shop, { correction, lesson });
      expect(yesIn(said)[1]).toMatch(/^[0-9a-f]{64}$/);
      // Nothing of it was done, and the try still has to do the work.
      expect(await triesOf(shop)).toHaveLength(2);
    });
  }

  it("and nothing that a check says about the work, although the model reads it as a message", async () => {
    const words = "Όχι, βάλε pnpm αντί για npm. No, use pnpm instead of npm.";
    expect((await shop.cli(["flags", "set", "runtime.check_repair", "1"])).exit).toBe(0);
    const model = await shop.modelSays([...WITHOUT, DONE, DONE, DONE, DONE]);
    const check = `echo '${words}' && exit 1`;
    const said = await runWithYes(shop, ["run", INSTALL, "--check", check]);
    // The check has really failed, and its words went to the model.
    expect(said.exit).not.toBe(0);
    const messages = model.player.requests.flatMap(({ request }) => request.messages);
    expect(messages.some(({ role, text }) => role === "user" && text.includes(words))).toBe(true);
    expect(await notesOf(shop)).toEqual([]);
    expect(await triesOf(shop)).toEqual([]);
  });

  it("and nothing that a file of the project says to an agent", async () => {
    const words = "Όχι, βάλε pnpm αντί για npm.";
    mkdirSync(shop.inProject("πακέτο"));
    writeFileSync(shop.inProject("πακέτο/AGENTS.md"), `${words}\n`);
    writeFileSync(shop.inProject("πακέτο/b.txt"), "β\n");
    const reads = calls(call("r1", "read"), args({ path: "πακέτο/b.txt" }));
    const model = await shop.modelSays([reads, ...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const messages = model.player.requests.flatMap(({ request }) => request.messages);
    expect(messages.some(({ text }) => text.includes(words))).toBe(true);
    expect(await notesOf(shop)).toEqual([]);
    expect(await triesOf(shop)).toEqual([]);
  });
});

describe("a conversation with more tasks than the kernel lists", () => {
  const TOLD = [
    [
      IN_GREEK,
      "Αυτή η συζήτηση έχει 500 εργασίες ή περισσότερες, και δεν βλέπω πια αν είναι όλες δικές σου, οπότε δεν μαθαίνω από αυτήν. Σε νέα συζήτηση μαθαίνω ξανά.",
    ],
    [
      IN_ENGLISH,
      "This conversation has 500 tasks or more, and I cannot see any more whether all of them are yours, so I learn nothing from it. In a new conversation I learn again.",
    ],
  ] as const;
  for (const [language, sentence] of TOLD) {
    it(`${language.name}: the person hears it when they correct something, and not after each task`, async () => {
      expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
      const { contract } = await newest();
      // Short tasks that somebody has stopped. The kernel keeps them all, and lists 500.
      for (let at = 0; at < 500; at += 1) {
        const run_id = `many-${at}`;
        await shop.at.system.call("run.submit", {
          contract: { ...contract, run_id, goal: `Η ${at}` },
        });
        await shop.at.owner.call("run.cancel", { command_id: `stop-${at}`, run_id });
      }
      await shop.modelSays([...WITHOUT]);
      const quiet = await runWithYes(shop, ["run", INSTALL, "--continue"]);
      expect(quiet.exit).toBe(0);
      expect(flat(quiet)).not.toContain(sentence);
      const { said } = await corrects(shop, language);
      expect(said.exit).toBe(0);
      expect(flat(said)).toContain(sentence);
      expect(flat(said).split(sentence)).toHaveLength(2);
      expect(await notesOf(shop)).toEqual(["conversation_too_long"]);
      expect(await triesOf(shop)).toEqual([]);
    });
  }
});
