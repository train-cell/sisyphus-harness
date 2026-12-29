/** Flowcharts of a model as text: what is drawn says the same as what was written, and what cannot be drawn clearly is not drawn. */
import { describe, expect, it } from "vitest";
import { cells } from "../../src/show/look.ts";
import { Canvas, DOWN, LEFT, NoRoom, RIGHT, UP } from "../../src/tui/diagram/canvas.ts";
import { diagramOf } from "../../src/tui/diagram/diagram.ts";
import { type Followed, follow, mirrored } from "./support/follow-lines.ts";

const drawn = (source: string, width = 78): string =>
  (diagramOf(source, width) ?? ["not drawn"]).join("\n");
/** A drawing as it stands in this file, without the line ends around it. */
const picture = (text: string): string => text.replace(/^\n|\n$/g, "");

describe("a flowchart", () => {
  it("goes down in rows, with the words of its edges, and an edge that leads back has its head above", () => {
    const source = `flowchart TD
      A[Start] --> B{Is it ok?}
      B -->|yes| C[Ship it]
      B -->|no| D[Fix it]
      D --> B
      C --> E((End))`;
    expect(drawn(source)).toBe(
      picture(`
               ┌───────┐
               │ Start │
               └───────┘
                   ▼
             ┌───────────┐
             < Is it ok? >
             └───────────┘
                │     ▲
     ┌──────────┴┐    │
    yes          no   │
     │           │   ┌┘
     ▼           ▼   │
┌─────────┐   ┌────────┐
│ Ship it │   │ Fix it │
└─────────┘   └────────┘
     ▼
  ╭─────╮
  │ End │
  ╰─────╯`),
    );
  });

  it("goes to the right as it was asked, and down when the screen has no room for that", () => {
    const source = "graph LR\n  user([Χρήστης]) --> cli[CLI] -- asks --> kernel[[Kernel]]";
    expect(drawn(source)).toBe(
      picture(`
╭─────────╮   ┌─────┐           ┌────────┐
│ Χρήστης │──▶│ CLI │── asks ──▶║ Kernel ║
╰─────────╯   └─────┘           └────────┘`),
    );
    const narrow = diagramOf(source, 36) ?? [];
    expect(narrow.join("\n")).toContain("▼");
    for (const line of narrow) expect(cells(line)).toBeLessThanOrEqual(36);
    expect(diagramOf(source, 9)).toBeNull();
  });

  it("knows the usual ways to write an edge, several at once, and the words of a node in quotation marks", () => {
    const source = `graph TD;
      %% a word to the reader
      A["f(x) &lt; 3"]:::warm --> B & C;
      classDef warm fill:#f96
      B -.-> D
      C == all ==> D; D --- E
      style A fill:#fff`;
    const text = drawn(source);
    expect(text).toContain("│ f(x) < 3 │");
    expect(text).toContain("┆");
    expect(text).toContain(" all");
    expect(text).not.toContain("fill");
  });

  it("wraps long words, also wide ones, and the box stays whole", () => {
    const lines = diagramOf(
      "graph TD\n A[ένα πολύ μεγάλο όνομα που δεν χωράει σε μία γραμμή] --> B[日本語のとても長い名前<br/>και άλλο]",
      40,
    );
    expect(lines).not.toBeNull();
    const boxes = (lines ?? []).filter((line) => line.includes("│"));
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    const [left = "", right = ""] = [boxes[0]?.trimStart(), boxes[0]];
    expect(left.startsWith("│") && right.endsWith("│")).toBe(true);
    expect(new Set(boxes.slice(0, 2).map(cells)).size).toBe(1);
  });

  it.each([
    ["another kind", "gantt\n title A"],
    ["a class diagram", "classDiagram\n A <|-- B"],
    ["boxes within a box", "graph TD\n subgraph one\n A --> B\n end"],
    ["boxes within a box that has no name", "graph TD\n subgraph\n A --> B\n end"],
    ["an edge of a node to itself", "graph TD\n A --> A"],
    ["a line that nobody understands", "graph TD\n A --> B\n A ~~~ C"],
    ["a node without an end", "graph TD\n A[one --> B"],
    ["a node that leads somewhere", 'graph TD\n A --> B\n click A "https://example.com"'],
    ["nothing", "graph TD"],
    [
      "more boxes than anybody reads",
      `graph TD\n${Array.from({ length: 61 }, (_, n) => ` n${n}`).join("\n")}`,
    ],
  ])("stays as it is written when it is or has %s", (_name, source) => {
    expect(diagramOf(source, 78)).toBeNull();
  });

  it("shows a sign that a terminal would obey or that nobody sees, and does not send it", () => {
    const text = drawn('graph TD\n A["one\u001b[31m\u202eowt"] --> B');
    expect(text).not.toMatch(/[\u202e]/);
    expect(text.includes("\u001b")).toBe(false);
    expect(text).toContain("owt");
  });
});

describe("the squares of a drawing", () => {
  const [FIRST, SECOND] = [1, 2];

  it("let two lines cross, and the one that goes the way of the drawing stays whole", () => {
    for (const [whole, sign] of [
      ["upright", "│"],
      ["level", "─"],
    ] as const) {
      const canvas = new Canvas(3, whole);
      canvas.line(1, 0, UP | DOWN, FIRST);
      canvas.line(1, 0, LEFT | RIGHT, SECOND);
      expect(canvas.lines()).toEqual([` ${sign}`]);
    }
  });

  it("let one line part, and no line of another edge touch it", () => {
    const canvas = new Canvas(3, "upright");
    canvas.line(1, 0, UP | RIGHT, FIRST);
    canvas.line(1, 0, DOWN, FIRST);
    expect(canvas.lines()).toEqual([" ├"]);
    expect(() => canvas.line(1, 0, LEFT | RIGHT, SECOND)).toThrow(NoRoom);
    expect(() => canvas.line(1, 0, UP | DOWN, SECOND)).toThrow(NoRoom);
  });

  it("have one thing each: no line goes through a word, and no word stands on a line or outside", () => {
    const canvas = new Canvas(4, "upright");
    canvas.write(0, 0, "語");
    expect(() => canvas.line(1, 0, UP | DOWN, FIRST)).toThrow(NoRoom);
    canvas.line(2, 0, UP | DOWN, FIRST);
    expect(() => canvas.write(2, 0, "a")).toThrow(NoRoom);
    expect(() => canvas.write(3, 0, "ab")).toThrow(NoRoom);
  });
});

/** The same numbers in each run. */
function dice(seed: number): (sides: number) => number {
  let now = seed;
  return (sides) => {
    now = (now * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((now / 2_147_483_648) * sides);
  };
}
const HEADS = [
  ["-->", "", ">"],
  ["-->", "", ">"],
  ["---", "", ""],
  ["-.->", "", ">"],
  ["<-->", ">", ">"],
  ["--x", "", "x"],
  ["--o", "", "o"],
] as const;

describe("words with a line break in them", () => {
  it("stand below each other in their box, with no sign for the break", () => {
    const lines =
      diagramOf('graph TD\n A["one<br/>two"] -->|yes<br>sure| B[three\\nfour]', 40) ?? [];
    const text = lines.join("\n");
    expect(text).toMatch(/│ one │\n *│ two │/u);
    expect(text).toMatch(/│ three │\n *│ four {2}│/u);
    expect(text).toContain("yes sure");
    expect(text).not.toContain("␊");
  });
});

describe("a flowchart that nobody would write", () => {
  it.each([
    ["more edges than a drawing can have", `${"a & ".repeat(11)}a --> ${"b & ".repeat(11)}b`],
    ["a line of thousands of letters", `A[${"λόγος ".repeat(400)}] --> B`],
  ])("stays as it is written: %s", (_name, body) => {
    expect(diagramOf(`graph TD\n${body}`, 1_000)).toBeNull();
  });

  it("does not keep the screen waiting", () => {
    const begun = performance.now();
    expect(diagramOf(`graph TD\nA --${" ".repeat(1_900)}x`, 78)).toBeNull();
    expect(performance.now() - begun).toBeLessThan(500);
  });
});

describe("whoever follows the lines of a drawing", () => {
  it.each(["TD", "LR", "BT", "RL"])(
    "finds each edge that was written and no other one: %s",
    (way) => {
      const isAsked = way === "TD" || way === "BT";
      let count = 0;
      for (let seed = 1; seed <= 250; seed += 1) {
        const roll = dice(seed);
        const size = 2 + roll(7);
        const names = [..."ABCDEFGHI"].slice(0, size);
        const lines: string[] = [];
        const wanted: string[] = [];
        for (let nth = 0; nth < 1 + roll(size * 2); nth += 1) {
          const [from = "A", to = "B"] = [names[roll(size)], names[roll(size)]];
          if (from === to) continue;
          const [line, tail, head] = HEADS[roll(HEADS.length)] ?? HEADS[0];
          lines.push(`${from} ${line}${roll(3) === 0 ? `|${nth}|` : ""} ${to}`);
          wanted.push(said({ from, to, tail, head }));
        }
        if (lines.length === 0) continue;
        // In each second drawing the boxes of a row are not of one size.
        const boxes = names.map((name, nth) => (seed % 2 === 0 ? name : sized(name, nth)));
        const made = diagramOf(`graph ${way}\n${boxes.join("\n")}\n${lines.join("\n")}`, 1_000);
        if (made === null) continue;
        count += 1;
        // A few have no arrow at all. They are as they were asked for.
        const isDown =
          made.some((line) => /[▼▲]/.test(line)) ||
          (isAsked && !made.some((line) => /[▶◀]/.test(line)));
        const found = follow(isDown ? made : mirrored(made));
        expect(found.map(said).sort(), `${lines.join("\n")}\n${made.join("\n")}`).toEqual(
          wanted.sort(),
        );
      }
      // Nearly all of them are drawn. One that would not be clear is not.
      expect(count).toBeGreaterThan(200);
    },
  );
});

/** A box with more words and lines than the one before it. */
const sized = (name: string, nth: number): string =>
  `${name}["${name}${" a".repeat((nth * 2) % 5)}${"<br>a".repeat(nth % 3)}"]`;

/** An edge is the same one from both of its ends. */
function said({ from, to, tail, head }: Followed): string {
  const mark = (sign: string) => (/[▲▼◀▶>]/.test(sign) ? ">" : sign);
  const [a, b] = [`${from}${mark(tail)}`, `${to}${mark(head)}`];
  return from < to ? `${a} ${b}` : `${b} ${a}`;
}
