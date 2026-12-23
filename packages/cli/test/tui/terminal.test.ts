/**
 * The interface as a person has it: the real program in a pseudo terminal, with the real kernel and a model that says what the test
 * wants (plan §14, H13, H15). What the keys mean in detail is tested on a terminal in memory. Here it is the whole way.
 */
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { columnsOf } from "./support/emulator.ts";
import { type Given, pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

const SETTLED_MS = 900;
let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
}, 60_000);
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());

function start(given: Given = {}): Terminal {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
}
const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const width = (line: string) =>
  [...letters.segment(line)].reduce((sum, { segment }) => sum + columnsOf(segment), 0);

/** Everything that the program has changed in the terminal is as before. */
async function givenBack(terminal: Terminal): Promise<number> {
  const { code, isSame } = await terminal.ended;
  const { screen } = terminal;
  expect({
    isSame,
    isAlternate: screen.isAlternate,
    isCursorOn: screen.isCursorOn,
    modes: [...screen.modes],
    keyboards: screen.keyboards,
    modifyOtherKeys: screen.modifyOtherKeys,
  }).toEqual({
    isSame: true,
    isAlternate: false,
    isCursorOn: true,
    modes: [],
    keyboards: 0,
    modifyOtherKeys: false,
  });
  return code;
}

describe("a task in the terminal", () => {
  it.each([
    [40, 30],
    [60, 30],
    [80, 30],
    [120, 40],
  ])("goes from the goal over a question to the receipt at %i columns", async (columns, rows) => {
    await shop.scene([
      bash("touch 'νέο αρχείο.txt' && echo έτοιμο", "c1"),
      says(text("Έγινε: **το αρχείο** είναι εκεί, 漢字 μαζί.")),
    ]);
    const at = start({ columns, rows, words: columns === 120 ? ["tui"] : [] });
    await at.sees("no run yet");
    at.save(`${columns}-1-start`);
    at.type("Φτιάξε ένα νέο αρχείο", KEY.enter);
    await at.sees("look closer");
    await pause(SETTLED_MS);
    at.save(`${columns}-2-question`);
    expect(at.text.replace(/\s+/g, " ")).toContain("touch 'νέο αρχείο.txt' && echo έτοιμο");
    expect(existsSync(shop.inProject("νέο αρχείο.txt"))).toBe(false);
    at.type("y");
    await at.sees("succeeded");
    await at.sees(/tokens|tok/);
    await pause(300);
    at.save(`${columns}-3-receipt`);
    expect(existsSync(shop.inProject("νέο αρχείο.txt"))).toBe(true);
    expect(at.text).toContain("το αρχείο");
    for (const line of at.screen.lines) expect(width(line)).toBeLessThanOrEqual(columns);
    at.type("/quit", KEY.enter);
    expect(await givenBack(at)).toBe(0);
    at.save(`${columns}-4-after`);
    expect(at.text).toContain("tui --session");
  });
});
