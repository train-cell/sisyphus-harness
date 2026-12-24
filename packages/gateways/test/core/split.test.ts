/** Long answers are cut at sensible points (plan H15). A cut never splits a code block, a letter from its accent or an emoji. */
import { describe, expect, it } from "vitest";
import { splitAnswer } from "../../src/core/split.ts";

const graphemes = (text: string): string[] =>
  [...new Intl.Segmenter("el").segment(text)].map((s) => s.segment);

describe("splitAnswer", () => {
  it("keeps a short answer in one part, in Greek and in English", () => {
    expect(splitAnswer("Καλημέρα, ο Νίκος είναι εδώ.", 100)).toEqual([
      "Καλημέρα, ο Νίκος είναι εδώ.",
    ]);
    expect(splitAnswer("Good morning, the tests pass.", 100)).toEqual([
      "Good morning, the tests pass.",
    ]);
  });

  it("cuts a long answer into parts that each fit, and loses no letter, in mixed text", () => {
    const sentence = "Η δοκιμή πέρασε. The test passed. Όλα καλά με το build. ";
    const text = sentence.repeat(30);
    const parts = splitAnswer(text, 120);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(graphemes(part).length).toBeLessThanOrEqual(120);
    expect(parts.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
  });

  it("prefers a paragraph, then a sentence, then a space as the place to cut", () => {
    const text = `${"α".repeat(40)}\n\n${"β".repeat(40)}`;
    expect(splitAnswer(text, 60).map((part) => part.trim())).toEqual([
      "α".repeat(40),
      "β".repeat(40),
    ]);
  });

  it("never cuts a code block, in English and in Greek comments", () => {
    const code = [
      "```ts",
      "// Η συνάρτηση γράφει το αρχείο.",
      `const x = "${"x".repeat(150)}";`,
      "```",
    ].join("\n");
    const text = `Δες τον κώδικα:\n${code}\nΤέλος.`;
    const parts = splitAnswer(text, 120);
    const holder = parts.find((part) => part.includes("```ts"));
    expect(holder).toBeDefined();
    expect(holder).toContain("```\n");
    for (const part of parts) {
      const fences = part.match(/```/g)?.length ?? 0;
      expect(fences % 2).toBe(0);
    }
  });

  it("never separates a Greek letter from its accent when the text is decomposed", () => {
    const decomposed = "ά".normalize("NFD");
    const text = `${"α".repeat(9)}${decomposed.repeat(20)}`;
    const parts = splitAnswer(text, 10);
    for (const part of parts) expect(part.charAt(0)).not.toMatch(/[\u0300-\u036f]/);
    expect(parts.join("")).toBe(text);
  });

  it("never splits an emoji sequence with joiners, in English and mixed text", () => {
    const family = "👨‍👩‍👧‍👦";
    const text = `Hi ${family}`.repeat(1) + ` ${family}`.repeat(12);
    const parts = splitAnswer(text, 8);
    for (const part of parts) {
      expect(part.startsWith("\u200d")).toBe(false);
      expect(part.endsWith("\u200d")).toBe(false);
    }
    expect(parts.join("")).toBe(text);
  });

  it("refuses a limit below one letter", () => {
    expect(() => splitAnswer("κείμενο", 0)).toThrow(/ERR_SPLIT_LIMIT/);
    expect(() => splitAnswer("κείμενο", 1.5)).toThrow(/ERR_SPLIT_LIMIT/);
  });
});
