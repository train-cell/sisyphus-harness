/** The terminal of the tests itself: what it gets wrong, every test of a screen would get wrong. */
import { describe, expect, it } from "vitest";
import { columnsOf, Emulator } from "./support/emulator.ts";

const ESC = "\u001b";

describe("the terminal of the tests", () => {
  it("puts Greek with accents, wide signs and pictures where a real one does", () => {
    expect(["ά", "α\u0301", "漢", "한", "🙂", "a", "\u200d"].map(columnsOf)).toEqual([
      1, 1, 2, 2, 2, 1, 0,
    ]);
    const screen = new Emulator(10, 2);
    screen.write("α\u0301漢x");
    expect(screen.cursor).toEqual({ row: 0, column: 4 });
    screen.write(`${ESC}[1;5Hy`);
    expect(screen.lines[0]).toBe("α\u0301漢xy");
  });

  it("moves, clears and wraps, also when a sequence comes in pieces", () => {
    const screen = new Emulator(5, 3);
    screen.write("abcdefg\r\nh");
    expect(screen.lines).toEqual(["abcde", "fg", "h"]);
    screen.write(`${ESC}[2;`);
    screen.write(`1H${ESC}[2Kx${ESC}[1A${ESC}[Ky`);
    expect(screen.lines).toEqual(["ay", "x", "h"]);
    screen.write(`${ESC}[2J`);
    expect(screen.text.trim()).toBe("");
  });

  it("has another screen, and remembers which modes nobody has given back", () => {
    const screen = new Emulator(20, 3);
    screen.write(`before${ESC}[?1049h${ESC}[?25l${ESC}[?2004h${ESC}[>7u${ESC}[Hinside`);
    expect([screen.isAlternate, screen.lines[0], screen.isCursorOn]).toEqual([
      true,
      "inside",
      false,
    ]);
    screen.write(`${ESC}[<u${ESC}[?1049l${ESC}[?25h`);
    expect([screen.isAlternate, screen.lines[0], screen.isCursorOn]).toEqual([
      false,
      "before",
      true,
    ]);
    expect([[...screen.modes], screen.keyboards]).toEqual([["2004"], 0]);
  });
});
