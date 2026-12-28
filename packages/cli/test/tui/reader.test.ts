/**
 * The mode for screen readers (plan §14, H13): the real program in a pseudo terminal. What it writes is read as bytes, because a screen reader
 * hears each of them: no movement of the cursor, no sign that is read aloud as noise, and a word for each change of what goes on.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { spoken } from "../../src/show/spoken.ts";
import { readerOn } from "../../src/tui/settings.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { type Given, pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());
function start(given: Given): Terminal {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
}
/** Whole lines only: nothing goes back in one, nothing is taken away, and nothing moves. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these signs move the cursor or begin a sequence
const MOVES = /[\u001b\u0007\b\u000b\u000c]|\r(?!\n)/u;
const NOISE = /[✓✗·⋯±▸▾❯→●◐◓◑◒│─█▀▄]/u;
const settingsWith = (value: object) => {
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  writeFileSync(join(shop.at.home, "config/terminal.json"), JSON.stringify(value), { mode: 0o600 });
};

describe("the mode for screen readers", () => {
  it("says each thing in a line of its own, and when the model thinks, writes, asks and has ended", async () => {
    // The last answer takes a moment, as an answer does. What is over at once has no line of its own.
    await shop.scene(
      [
        writes("νέο.txt", "ένα\nδύο\n"),
        bash("sleep 0.3; exit 3", "c2"),
        says(text("Έγινε το **αρχείο**.\nΚάτι δεν πέτυχε.", 600)),
      ],
      { sleep: pause },
    );
    // A terminal that can show links gets none here: they are signs between the letters.
    const at = start({ words: ["--reader"], env: { TERM_PROGRAM: "iTerm.app" } });
    await at.hears("last: no run yet");
    at.type("Φτιάξε το\n");
    await at.hears("Question: may this happen once?");
    await pause(1_000);
    at.type("yes\n");
    await at.hears("command: sleep 0.3; exit 3");
    await pause(1_000);
    at.type("yes\n");
    await at.hears("It has ended, and it is your turn.");
    const { raw } = at.screen;
    at.save("reader");
    expect(raw).not.toMatch(MOVES);
    expect(raw).not.toMatch(NOISE);
    const order = [
      "you: Φτιάξε το",
      "Question: may this happen once?",
      "done: write νέο.txt",
      "failed: ",
      "The model writes.",
      "agent: Έγινε το **αρχείο**.",
      "result: succeeded",
      "It has ended, and it is your turn.",
    ].map((words) => [words, raw.indexOf(words)] as const);
    expect(order.filter(([, place]) => place < 0)).toEqual([]);
    expect(order.toSorted((a, b) => a[1] - b[1])).toEqual(order);
    // Where these two stand depends on how fast the model was.
    expect(raw).toContain("\nThe model thinks.\r\n");
    expect(raw.split("changed: 1 file, 2 more\r\n").slice(1)).toEqual([
      expect.stringMatching(/^ {2}νέο\.txt {2}new, 2 more\r\n/u),
    ]);
    at.type(KEY.ctrlD);
    expect((await at.ended).code).toBe(0);
    // The terminal itself shows the key and takes it back with two signs. The program writes none.
    expect(at.screen.raw.slice(raw.length).replace("^D\b\b", "")).not.toMatch(MOVES);
  });

  it("begins by itself where the system says that a reader is there, and the file has the last word", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    const env = { ACCESSIBILITY_ENABLED: "1" };
    const found = start({ env });
    await found.hears("last: ");
    expect(found.screen.raw).not.toMatch(MOVES);
    settingsWith({ reader: "off" });
    const drawn = start({ env });
    await drawn.sees("no run yet");
    expect(drawn.screen.raw).toMatch(MOVES);
    settingsWith({ reader: "on" });
    const kept = start({});
    await kept.hears("last: ");
    expect(kept.screen.raw).not.toMatch(MOVES);
    expect(kept.screen.raw).not.toMatch(NOISE);
    settingsWith({});
  });

  it("is asked for by nothing else", () => {
    expect(readerOn("auto", {})).toBe(false);
    expect(readerOn("auto", { ACCESSIBILITY_ENABLED: "0", GNOME_ACCESSIBILITY: "1" })).toBe(false);
    expect(readerOn("auto", { ACCESSIBILITY_ENABLED: "1" })).toBe(true);
    expect(readerOn("on", {})).toBe(true);
    expect(readerOn("off", { ACCESSIBILITY_ENABLED: "1" })).toBe(false);
  });

  it("shows what a yes allows sign by sign, also in the other commands", async () => {
    const command = "touch '✓ a · b → c'";
    await shop.scene([bash(command), says(text("Έτοιμο."))]);
    const asked = await shop.cli(["--reader", "run", "--no-check", "Τρέξε το"], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    // In the question, and in the line that says what runs.
    expect(asked.screen).toContain(`bash: ${command}`);
    expect(asked.screen.split(command).length).toBeGreaterThan(3);
  });

  it("holds for the other commands too, and what a program reads stays as it was", async () => {
    await shop.scene([says(text("Έτοιμο · ✓ όλα."))]);
    const said = await shop.cli(["--reader", "run", "--no-check", "Πες κάτι"], {
      isTerminal: true,
    });
    expect(said.exit).toBe(0);
    expect(said.out).toContain("done: succeeded");
    // The words of the model are its own.
    expect(said.out).toContain("Έτοιμο · ✓ όλα.");
    expect(said.screen.replace("Έτοιμο · ✓ όλα.", "")).not.toMatch(NOISE);
    const shown = await shop.cli(["inspect", "last", "--reader"]);
    expect(shown.out).toContain("succeeded");
    expect(shown.out).not.toMatch(MOVES);
    expect(shown.out).not.toMatch(NOISE);
    const plain = await shop.cli(["inspect", "last", "--json"]);
    expect((await shop.cli(["inspect", "last", "--json", "--reader"])).out).toBe(plain.out);
    // The file says how lines on a terminal look. What goes into a pipe is the same with and without it.
    const piped = (await shop.cli(["inspect", "last"])).out;
    writeFileSync(join(shop.at.home, "config/terminal.json"), '{"reader": "on"}', { mode: 0o600 });
    expect((await shop.cli(["inspect", "last"])).out).toBe(piped);
    const seen = await shop.cli(["inspect", "last"], { isTerminal: true });
    expect(seen.screen).not.toMatch(NOISE);
    rmSync(join(shop.at.home, "config/terminal.json"));
  });
});

describe("a line for the ear", () => {
  it("has a word for a sign, a comma for a point between two things, and leaves the rest", () => {
    expect(spoken("✓ succeeded\n  ✗ tests: 3 failed\n  ! look\n  ? nobody knows")).toBe(
      "done: succeeded\n  failed: tests: 3 failed\n  note: look\n  not known: nobody knows",
    );
    expect(spoken("· 3 min 2 s · 12 tokens · $0.02")).toBe("3 min 2 s, 12 tokens, $0.02");
    expect(spoken("→ another model\nplan → ask")).toBe("next: another model\nplan to ask");
    expect(spoken("a│b ── c")).toBe("a b c");
    expect(spoken("no sign! really? 3.5")).toBe("no sign! really? 3.5");
  });
});
