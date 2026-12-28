/** Which comments of a file are words for the model, and which only look like it. */
import { describe, expect, it } from "vitest";
import { marksIn } from "../../src/work/marks.ts";

const kinds = (text: string) => marksIn(text).map(({ kind, words }) => [kind, words]);

describe("a comment that ends in a mark", () => {
  it("is an order, a question or something to know, in the comments of many languages", () => {
    const text = [
      "const a = 1; // rename it to total AI!",
      "# γιατί είναι εδώ; AI?",
      "-- this table is old AI",
      "; add a rule AI!",
      "% shorten this AI!",
      "/* make it round AI! */",
      "<!-- say it in Greek AI! -->",
      "{/* a button here AI! */}",
      "x = 1  # twice AI!",
    ].join("\n");
    expect(kinds(text)).toEqual([
      ["do", "rename it to total"],
      ["ask", "γιατί είναι εδώ;"],
      ["note", "this table is old"],
      ["do", "add a rule"],
      ["do", "shorten this"],
      ["do", "make it round"],
      ["do", "say it in Greek"],
      ["do", "a button here"],
      ["do", "twice"],
    ]);
  });

  it("is none without a sign of a comment, in a text of the program, in an address, or in the middle of a line", () => {
    const text = [
      "Make it round AI!",
      'print("# do it AI!")',
      "see http://example.org/AI!",
      "// AI! is a mark, and this line speaks about it",
      "// OPENAI!",
      "// ai!",
      "color: #AI!",
    ].join("\n");
    expect(kinds(text)).toEqual([]);
  });

  it("takes the lines of the same comment above it along, and stops at code, at an empty line and at another mark", () => {
    const text = [
      "// the licence of the file",
      "",
      "// first AI!",
      "// Read the file once",
      "// and keep it for the day. AI!",
      "const a = 1;",
      "// not this one",
      "const b = 2; // but this AI!",
    ].join("\r\n");
    expect(marksIn(text)).toEqual([
      { kind: "do", words: "first", first: 3, last: 3, lines: ["// first AI!"] },
      {
        ...{ kind: "do", words: "Read the file once and keep it for the day.", first: 4, last: 5 },
        lines: ["// Read the file once", "// and keep it for the day. AI!"],
      },
      { kind: "do", words: "but this", first: 8, last: 8, lines: ["const b = 2; // but this AI!"] },
    ]);
  });

  it("takes at most ten lines above it, and shows no sign that acts in a terminal", () => {
    const lines = [
      ...Array.from({ length: 14 }, (_, at) => `# line ${at + 1}`),
      "# do\u001b[2J it AI!",
    ];
    const [mark] = marksIn(lines.join("\n"));
    expect(mark).toMatchObject({ first: 5, last: 15 });
    expect(JSON.stringify(mark)).not.toContain("\\u001b");
  });
});
