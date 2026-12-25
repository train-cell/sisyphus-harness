/** Long answers are cut at sensible points (plan H15). A cut never splits a letter from its accent or an emoji, and code stays code. */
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

  it("keeps a code block whole when it fits into a part, with nothing else cut off from it", () => {
    const code = "```ts\n// Η συνάρτηση γράφει το αρχείο.\nconst x = 1;\n```\n";
    const text = `${"Δες τον κώδικα. ".repeat(5)}\n${code}Τέλος.`;
    const parts = splitAnswer(text, 100);
    expect(parts.filter((part) => part.includes(code))).toHaveLength(1);
  });

  it("closes the fence of a long code block at the end of a part and opens it again with the same language", () => {
    const lines = Array.from({ length: 40 }, (_, at) => `const α${at} = "${at}"; // σχόλιο`);
    for (const [open, close] of [
      ["```ts", "```"],
      ["~~~~ python", "~~~~"],
      ["  ```", "```"],
    ] as const) {
      const text = `Πριν.\n${open}\n${lines.join("\n")}\n${close}\nΜετά.`;
      const parts = splitAnswer(text, 200);
      const blocks = parts.filter((part) => part.startsWith(open));
      expect(blocks.length).toBeGreaterThan(5);
      for (const block of blocks) {
        expect(graphemes(block).length).toBeLessThanOrEqual(200);
        expect(block.endsWith(`\n${close}\n`)).toBe(true);
      }
      const code = blocks.flatMap((block) => block.trimEnd().split("\n").slice(1, -1));
      expect(code).toEqual(lines);
      expect([parts[0], parts.at(-1)]).toEqual(["Πριν.\n", "Μετά."]);
    }
  });

  it("cuts a line of code that is longer than a part, and closes a block that the answer never closed", () => {
    const text = `\`\`\`\nconst x = "${"ξ".repeat(300)}";\nτέλος`;
    const parts = splitAnswer(text, 100);
    for (const part of parts) {
      expect(graphemes(part).length).toBeLessThanOrEqual(100);
      expect(part).toMatch(/^```\n[\s\S]*\n```\n$/);
    }
    expect(parts.map((part) => part.split("\n").slice(1, -2).join("")).join("")).toBe(
      `const x = "${"ξ".repeat(300)}";τέλος`,
    );
  });

  it("does not take other signs for a fence: marks inside a line, another mark, or a shorter one", () => {
    const inner = "~~~\n``\n````js\n";
    const text = `\`\`\`\`\n${inner}\`\`\`\n\`\`\`\`\nΈξω από τον κώδικα.`;
    const parts = splitAnswer(text, 28);
    expect(parts[0]).toBe(`\`\`\`\`\n${inner}\`\`\`\n\`\`\`\`\n`);
    expect(splitAnswer(`Γράψε \`\`\`x\`\`\` εδώ ${"λέξη ".repeat(30)}`, 40).join("")).not.toContain(
      "\n```",
    );
  });

  it("a fence that leaves no room for code is shown as it is, and still nothing is too long", () => {
    const text = `\`\`\`${"α".repeat(50)}\n${"κώδικας\n".repeat(20)}\`\`\`\n`;
    for (const most of [5, 9, 12, 20, 60])
      for (const part of splitAnswer(text, most))
        expect(graphemes(part).length).toBeLessThanOrEqual(most);
  });

  it("measures as the channel does: letters, characters, units of UTF-16 or bytes", () => {
    const family = "👨‍👩‍👧‍👦";
    const text = `${family} καλημέρα ${"ά".normalize("NFD")} hello `.repeat(40);
    const measures = {
      graphemes: (part: string) => graphemes(part).length,
      characters: (part: string) => [...part].length,
      utf16: (part: string) => part.length,
      bytes: (part: string) => Buffer.byteLength(part),
    };
    for (const counts of ["graphemes", "characters", "utf16", "bytes"] as const) {
      const parts = splitAnswer(text, 60, counts);
      for (const part of parts) {
        expect(measures[counts](part)).toBeLessThanOrEqual(60);
        expect(part.isWellFormed()).toBe(true);
      }
      expect(parts.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
      expect(parts.join("").split(family)).toHaveLength(41);
    }
    // More is in a part when the channel counts what a person sees.
    expect(splitAnswer(text, 60, "graphemes").length).toBeLessThan(
      splitAnswer(text, 60, "bytes").length,
    );
  });

  it("no part is only spaces, however long they are", () => {
    const text = `α${" ".repeat(50)}β\n\n\n\n\n\n\n\n\n\n\n\nγ`;
    const parts = splitAnswer(text, 10);
    for (const part of parts) {
      expect(part.trim()).not.toBe("");
      expect(part.length).toBeLessThanOrEqual(10);
    }
    expect(parts.join("").replace(/\s/g, "")).toBe("αβγ");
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
    expect(parts.join("").split(family)).toHaveLength(14);
  });

  it("refuses a limit below one letter", () => {
    expect(() => splitAnswer("κείμενο", 0)).toThrow(/ERR_SPLIT_LIMIT/);
    expect(() => splitAnswer("κείμενο", 1.5)).toThrow(/ERR_SPLIT_LIMIT/);
    expect(() => splitAnswer("κείμενο", 1, "bytes")).toThrow(/ERR_SPLIT_LIMIT/);
  });
});
