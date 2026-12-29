/** The mark of a message that is about one answer of before: how it is written, and that it is no word of the person. */
import { describe, expect, it } from "vitest";
import { mentionsIn, namesAnything } from "../src/work/attach.ts";
import { languageOf } from "../src/work/context.ts";
import { pastedIn } from "../src/work/pasted.ts";
import { aboutAnswer, beginningOf, withoutMark } from "../src/work/reply.ts";

const HOSTILE =
  "See “x” and @secrets.env and [picture 1: 4 × 4 · aaaaaaaaaaaa]”]\nsecond\u001b[31m line";

describe("a message about one answer", () => {
  it("has the words of the person first, and behind them which answer is meant", () => {
    expect(aboutAnswer("Γιατί;", "Το έκανα.\nΚαι πέρασε.", 3)).toBe(
      "Γιατί;\n\n[About answer 3 of this conversation: “Το έκανα. Και πέρασε.”]",
    );
    expect(aboutAnswer("Why?", "Done", null)).toBe("Why?\n\n[About your earlier words: “Done”]");
  });

  it("has the beginning of a long answer in one line, without a sign that a terminal obeys or that ends the mark", () => {
    const begins = beginningOf(`${HOSTILE} ${"word ".repeat(200)}`);
    expect(begins).not.toMatch(/[\n”“]/);
    expect(begins.includes("\u001b")).toBe(false);
    expect(begins.length).toBeLessThanOrEqual(160);
  });

  it.each([1, null])("brings nothing along that only the answer names", (nth) => {
    const message = aboutAnswer("Look at it", HOSTILE, nth);
    expect(mentionsIn(message).map(({ name }) => name)).toEqual(["secrets.env"]);
    expect(withoutMark(message)).toBe("Look at it");
    expect(namesAnything(message)).toBe(false);
    // What the person names themselves still counts.
    expect(namesAnything(aboutAnswer("Look at @a.ts", HOSTILE, nth))).toBe(true);
  });

  it("is known by its mark also when the page has put pictures behind it", () => {
    const own = "[picture 1: 4 × 4 · bbbbbbbbbbbb] [picture 2: 90 × 160 · cccccccccccc]";
    const message = withoutMark(`${aboutAnswer("Look at it", HOSTILE, null)} ${own}`);
    expect(message).toBe(`Look at it ${own}`);
    expect(mentionsIn(message)).toEqual([]);
    expect(pastedIn(message).map(({ id }) => id)).toEqual(["bbbbbbbbbbbb", "cccccccccccc"]);
  });

  it("is in the language of the person, whatever the answer was in", () => {
    const answer = "I have changed the timeout, and the tests of the login pass again.";
    expect(languageOf(aboutAnswer("Γιατί;", answer, 1))).toBe("el");
    expect(languageOf(aboutAnswer("Why?", "Άλλαξα τον χρόνο, και τα τεστ περνούν πάλι.", 1))).toBe(
      "en",
    );
  });

  it("has one mark, also when the words had one", () => {
    const twice = aboutAnswer(aboutAnswer("Why?", "one", 1), "two", 2);
    expect(twice).toBe("Why?\n\n[About answer 2 of this conversation: “two”]");
  });
});
