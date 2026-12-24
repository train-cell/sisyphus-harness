/** Signs that nobody sees: which there are, where they are taken out, and where they are written out (plan H12, H13). */
import { describe, expect, it } from "vitest";
import { visible, written, writtenInText } from "../src/text.ts";

const named = (sign: string) =>
  `<${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`;
const every = Array.from({ length: 0x110000 }, (_, code) => code)
  .filter((code) => code < 0xd800 || code > 0xdfff)
  .map((code) => String.fromCodePoint(code));

describe("a sign that nobody sees", () => {
  it.each([
    ["a joiner", "\u200d"],
    ["the opposite of a joiner", "\u200c"],
    ["a space without a width", "\u200b"],
    ["a mark that turns the direction", "\u202e"],
    ["the end of a line or a paragraph", "\u2028\u2029"],
    ["a joiner of accents", "\u034f"],
    ["fillers of Korean", "\u115f\u1160\u3164\uffa0"],
    ["vowels of Khmer without a shape", "\u17b4\u17b5"],
    ["a sign of Braille without a dot", "\u2800"],
    ["variants of a letter", "\ufe00\ufe0e\ufe0f\u{e0100}\u180b\u180f"],
    ["letters of a tag", "\u{e0041}"],
    ["spaces that are none for a shell", "\u00a0\u1680\u2002\u2007\u200a\u202f\u205f\u3000"],
    ["signs without a meaning", "\ue000\u0378\uffff"],
    ["orders to a terminal", "\u0000\u0007\u001b\u007f\u009b"],
    ["the end of a line, a tabulator", "\n\t\r"],
  ])("is written out where somebody says yes to a text: %s", (_, signs) => {
    for (const sign of signs) {
      expect(written(`rm${sign} x`, named)).toBe(`rm${named(sign)} x`);
      expect(written(sign, named)).toBe(named(sign));
    }
  });

  it("is written out there wherever it is taken out of a text", () => {
    expect(every.filter((sign) => visible(sign) !== sign && written(sign, named) === sign)).toEqual(
      [],
    );
  });

  it("is none of the signs that a person reads", () => {
    const text = "ls -l 'Καλημέρα, ἄνθρωπε!' «漢字» e\u0301 🎉 α̈ → ✓ №1 żółć";
    expect(written(text, named)).toBe(text);
    expect(written("half \ud800 a sign", named)).toBe("half \ufffd a sign");
  });

  it("can also be a pile of accents, which covers the lines around it", () => {
    const greek = "ᾅ".normalize("NFD");
    const shown = written(`Z${"\u0301".repeat(9)} ${greek}`, named);
    expect(shown).toBe(`Z${"\u0301".repeat(6)}<0301><0301><0301> ${greek}`);
  });
});

describe("a usual text", () => {
  it.each([
    ["pictures of several signs", "👨‍👩‍👧‍👦 ❤️ ☺︎ 1️⃣ 👍🏽 🇬🇷 🏴󠁧󠁢󠁥󠁮󠁧󠁿"],
    ["Persian and Hindi", "می‌خواهم क्‍ष"],
    ["French, with its spaces", "«\u00a0oui\u202f»"],
    ["pictures of a font for programs", "\ue0b0 main"],
  ])("keeps what belongs to it: %s", (_, text) => {
    expect(writtenInText(text, named)).toBe(text);
  });

  it("hides nothing between other letters", () => {
    expect(writtenInText("ma\u200din a\ufe0fb \u200c1 x\u200d \u3164\u2800\u202e", named)).toBe(
      "ma<200D>in a<FE0F>b <200C>1 x<200D> <3164><2800><202E>",
    );
  });

  it("is read at once, also a long one", () => {
    const text = "const x = 'καλημέρα κόσμε' + 1; // 👍 fine\n".repeat(25_000);
    const start = performance.now();
    expect(writtenInText(text, (sign) => sign)).toBe(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
