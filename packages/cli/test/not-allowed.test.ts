/**
 * What a person reads later about a command that nobody could allow (plan §6.2): once, whole, and with what would have helped. The command
 * line, the kernel and the run are the real ones. stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { FAILED_WITHOUT } from "../../tools/src/index.ts";
import { Output } from "../src/output.ts";
import { EventLines } from "../src/show/events.ts";
import { plainLook } from "./support/terminal.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";
import { told } from "./tui/support/events.ts";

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
  // The line that tells it has the command and the reason. A second one with a code says nothing more, and one mark is enough.
  expect(all).not.toContain("ERR_APPROVAL_DENIED");
  expect(all).not.toContain("· ?");
});

const RULES = "config/rules.toml";
const MODE = "--mode accept-edits";
const WAIT = "--wait-minutes N";

it.each([
  ["a command in the mode ask", [], bash("touch m1.txt"), [RULES, MODE, WAIT]],
  ["a file in the mode ask", [], writes("m2.txt", "x\n"), [MODE, WAIT]],
  ["a push in the mode ask", [], bash("git push origin main"), [WAIT]],
  ["a command", ["--mode", "accept-edits"], bash("touch m3.txt"), [RULES, WAIT]],
  ["a push", ["--mode", "accept-edits"], bash("git push origin main"), [WAIT]],
])("the end names only what would have helped: %s", async (_what, mode, asked, helps) => {
  await shop.scene([asked, says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "Κάνε το", ...mode, ...NONE]);
  const end = ran.err.replace(/\s+/gu, " ");
  expect(end).toContain("one question of this run had no answer");
  expect([RULES, MODE, WAIT].filter((help) => end.includes(help))).toEqual(helps);
});

it("what the end says holds: with that mode and such a rule the command needs nobody", async () => {
  writeFileSync(
    join(shop.at.home, RULES),
    'version = 1\npolicy_version = "1.0.0"\n\n[[command]]\nid = "mine"\ndecision = "allow"\nprefix = ["touch", "allowed.txt"]\nreason = "x"\nmatch = ["touch allowed.txt"]\nnot_match = ["touch b"]\n',
  );
  const ends: string[] = [];
  for (const mode of [[], ["--mode", "accept-edits"]]) {
    await shop.scene([bash("touch allowed.txt"), says(text("Έτοιμο."))]);
    const ran = await shop.cli(["run", "Φτιάξε το αρχείο", ...mode, ...NONE]);
    ends.push(`${ran.out}\n${ran.err}`);
  }
  rmSync(join(shop.at.home, RULES));
  expect(
    ends.map((end) => end.includes("had no answer")),
    ends.join("\n"),
  ).toEqual([true, false]);
  expect(existsSync(shop.inProject("allowed.txt"))).toBe(true);
});

it("another failure of the same tool keeps its line, also right behind it", async () => {
  await shop.scene([bash("touch c.txt"), bash("cat λείπει.txt", "c2"), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "Φτιάξε το αρχείο", ...NONE]);
  expect(times(ran.out, "✗ bash:"), ran.out).toBe(1);
  expect(ran.out).toContain("✗ bash: ERR_EXIT_CODE");
});

it("only the call that was told goes without a line of its own: one beside it that failed by itself has one", () => {
  const { stdout, stderr } = process;
  const lines = new EventLines(new Output("human", stdout, stderr), plainLook());
  const event = told();
  const result = (tool: string, code: string) =>
    lines.lineOf(event("tool_result", { tool, ok: false, code }));
  expect(lines.lineOf(event("approval_needed", { summary: "bash: x", nobody_here: true }))).toBe(
    `? ${SAID}: bash: x`,
  );
  // Two calls of one answer end in any order.
  expect(result("read", "ERR_NOT_FOUND")).toBe("✗ read: ERR_NOT_FOUND");
  expect(result("bash", "ERR_APPROVAL_DENIED")).toBeNull();
  // Nobody has told this one: here a person has said no.
  expect(result("bash", "ERR_APPROVAL_DENIED")).toBe("✗ bash: ERR_APPROVAL_DENIED");
});

it("a command that failed without a network says so in one line, in the language of the person", () => {
  const { stdout, stderr } = process;
  const event = told();
  const { code, other } = FAILED_WITHOUT;
  const inWords = (language: "en" | "el", why: string) =>
    new EventLines(new Output("human", stdout, stderr), {
      ...plainLook(),
      ...{ width: 200, language },
    }).lineOf(event("tool_result", { tool: "bash", ok: false, code: "ERR_EXIT_CODE", why }));
  expect(inWords("en", code)).toBe(`✗ bash: ${code} (ERR_EXIT_CODE)`);
  expect(inWords("el", code)).toBe(
    "✗ bash: εδώ μια εντολή δεν έχει δίκτυο, ούτε μετά από ναι (ERR_EXIT_CODE)",
  );
  expect(inWords("el", other)).toBe(
    "✗ bash: η έξοδος μιλά για δίκτυο που λείπει: εδώ μια εντολή δεν έχει, ούτε μετά από ναι (ERR_EXIT_CODE)",
  );
  // Words that nobody has put into Greek stay as the record has them.
  expect(inWords("el", "Start Docker.")).toBe("✗ bash: Start Docker. (ERR_EXIT_CODE)");
});

it("whoever follows the run from another terminal reads it there", async () => {
  await shop.scene([bash(LONG), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "--json", "Φτιάξε το αρχείο", ...NONE]);
  const { run_id } = ran.json() as { run_id: string };
  const seen = await shop.cli(["watch", run_id]);
  expect(times(seen.out, `${SAID}: bash: ${LONG}`), seen.out).toBe(1);
  expect(seen.out).not.toContain("an approval is needed");
  expect(seen.out).not.toContain("ERR_APPROVAL_DENIED");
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
