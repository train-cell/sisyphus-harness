/**
 * What a person reads later about a command that nobody could allow (plan §6.2): once, whole, and with what would have helped. The command
 * line, the kernel and the run are the real ones. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** Longer than a line of the terminal, so that a cut one is noticed. */
const LONG = `touch "ένα αρχείο.txt" && touch ${"b".repeat(150)}.txt`;
const SAID = "not allowed, because nobody is here";
const NONE = ["--check", "true"];
const times = (all: string, part: string) => all.split(part).length - 1;

it("a command that nobody could allow is told once and whole, and the end says what would help", async () => {
  await shop.scene([bash(LONG), bash("touch c.txt", "c2"), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "Φτιάξε τα αρχεία", ...NONE]);
  const all = `${ran.out}\n${ran.err}`;
  expect([times(all, SAID), times(all, "an approval is needed")], all).toEqual([2, 0]);
  expect(ran.err).toContain(`${SAID}: bash: ${LONG}`);
  expect(ran.err).toContain("2 questions of this run had no answer");
  expect(ran.err).toContain("config/rules.toml");
  expect(ran.err).toContain("--wait-minutes");
});

it("whoever follows the run from another terminal reads it there", async () => {
  await shop.scene([bash(LONG), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "--json", "Φτιάξε το αρχείο", ...NONE]);
  const { run_id } = ran.json() as { run_id: string };
  const seen = await shop.cli(["watch", run_id]);
  expect(times(seen.out, `${SAID}: bash: ${LONG}`), seen.out).toBe(1);
  expect(seen.out).not.toContain("an approval is needed");
});

it.each(["--json", "--jsonl"])(
  "a program that reads %s gets it beside the answer",
  async (form) => {
    await shop.scene([bash(LONG), says(text("Έτοιμο."))]);
    const ran = await shop.cli(["run", form, "Φτιάξε το αρχείο", ...NONE]);
    expect(ran.err).toContain(`${SAID}: bash: ${LONG}`);
    for (const line of ran.out.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
  },
);
