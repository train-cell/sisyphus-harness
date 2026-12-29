/** The boulder, the card and the persona of the start screen (plan §14, H15). */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boulder, FRAMES } from "../../src/art/boulder.ts";
import { broken, card } from "../../src/art/card.ts";
import { readPersona } from "../../src/art/persona.ts";
import { startLines } from "../../src/art/start.ts";
import { cells } from "../../src/show/look.ts";
import { plainOf, themeOf } from "../../src/tui/theme.ts";

const none = themeOf({ width: 80, colors: "none" });
const full = themeOf({ width: 80, colors: "full" });
const ESC = "\u001b";

describe("the boulder", () => {
  it.each([
    ["wide", 30, 9],
    ["compact", 15, 4],
  ] as const)("is %s: %i columns and %i lines, in every place on its slope", (size, wide, high) => {
    for (let frame = 0; frame < FRAMES; frame += 1) {
      for (const colors of ["none", "some", "full"] as const) {
        const lines = boulder({ size, frame, colors });
        expect(lines).toHaveLength(high);
        for (const line of lines) expect(cells(plainOf(line))).toBe(wide);
      }
    }
  });

  it("moves up the slope and then rests", () => {
    const at = (frame: number) => boulder({ size: "wide", frame, colors: "none" }).join("\n");
    const seen = new Set(Array.from({ length: FRAMES }, (_, frame) => at(frame)));
    expect(seen.size).toBeGreaterThan(5);
    expect(at(FRAMES)).toBe(at(FRAMES - 1));
  });

  it("has no color where none is wanted, and is still a picture", () => {
    const picture = boulder({ size: "wide", frame: FRAMES, colors: "none" }).join("\n");
    expect(picture).not.toContain(ESC);
    expect(picture.replace(/\s/g, "").length).toBeGreaterThan(60);
    expect(boulder({ size: "wide", frame: FRAMES, colors: "full" }).join("")).toContain("38;2;");
    expect(boulder({ size: "wide", frame: FRAMES, colors: "some" }).join("")).toContain("38;5;");
  });
});

describe("the card", () => {
  const rows = [
    { name: "project", text: "έργο με μεγάλο όνομα · branch δοκιμή" },
    { name: "kernel", text: "runs 0.1.0", tone: "good" as const },
  ];

  it.each([24, 40, 60])("keeps its frame at %i columns, with Greek and colors", (width) => {
    for (const theme of [none, full]) {
      const lines = card("signs", rows, width, theme).map(plainOf);
      expect(lines.map(cells)).toEqual(lines.map(() => width));
      expect(lines[0]).toMatch(/^╭─ signs ─+╮$/);
      expect(lines.at(-1)).toMatch(/^╰─+╯$/);
    }
  });

  it("puts what does not fit into more lines and loses no word", () => {
    const text = card("signs", rows, 30, none)
      .join(" ")
      .replace(/[│╭╮╰╯─]/g, " ");
    for (const word of ["έργο", "μεγάλο", "όνομα", "branch", "δοκιμή"])
      expect(text).toContain(word);
  });
});

describe("the start screen", () => {
  const given = {
    vitals: [{ name: "kernel", text: "runs" }],
    answers: [
      { name: "project", text: "demo · branch main" },
      { name: "may", text: "asks before each change" },
    ],
    persona: null,
    frame: FRAMES,
    hasArt: true,
    rows: 24,
  };

  it("has the boulder beside the card from 80 columns, and above everything below that", () => {
    const wide = startLines({ ...given, width: 80, theme: none });
    expect(wide.some((line) => /[^\s].*│ kernel/.test(line))).toBe(true);
    const narrow = startLines({ ...given, width: 60, theme: none });
    expect(narrow.some((line) => /│/.test(line))).toBe(false);
    expect(narrow.length).toBeLessThan(wide.length + 6);
  });

  it.each([40, 60, 80, 120])("fits %i columns and shows every answer", (width) => {
    const theme = themeOf({ width, colors: "none" });
    const lines = startLines({ ...given, width, theme });
    for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(width);
    expect(lines.join("\n")).toContain("asks before each change");
  });

  it("is only its words without the banner", () => {
    const lines = startLines({ ...given, hasArt: false, width: 80, theme: none });
    expect(lines.join("\n")).not.toMatch(/[│╭▀▄█#*]/);
    expect(lines.join("\n")).toContain("kernel");
    expect(lines.join("\n")).toContain("branch main");
  });

  it("leaves the picture away on a low screen, never the answers", () => {
    const lines = startLines({ ...given, rows: 6, width: 80, theme: none });
    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines.join("\n")).not.toMatch(/[▀▄█]/);
    expect(lines.join("\n")).toContain("asks before each change");
  });
});

describe("the persona", () => {
  it("is the name and the first words of SOUL.md, and nothing when there is no such file", async () => {
    const home = await mkdtemp(join(tmpdir(), "soul-"));
    try {
      expect(await readPersona(home)).toBeNull();
      const text = "# Ο Σίσυφος\n\nΣπρώχνει ξανά,\nκάθε πρωί.\n\n## More\nx\n";
      await writeFile(join(home, "SOUL.md"), text);
      expect(await readPersona(home)).toEqual({
        name: "Ο Σίσυφος",
        words: "Σπρώχνει ξανά, κάθε πρωί.",
      });
      await writeFile(join(home, "SOUL.md"), `${ESC}[2J\u202eonly words\n`);
      expect(await readPersona(home)).toEqual({ name: null, words: "[2Jonly words" });
    } finally {
      await rm(home, { recursive: true });
    }
  });
});

describe("words in lines", () => {
  it("keep the spaces before them, because in a script each of them counts", () => {
    expect(broken("def f():\n    return 1\n  a  b", 20)).toEqual([
      "def f():",
      "    return 1",
      "  a  b",
    ]);
    expect(broken("    ένα δύο τρία τέσσερα", 14)).toEqual([
      "    ένα δύο",
      "    τρία",
      "    τέσσερα",
    ]);
  });

  it("lose no letter, however narrow it is", () => {
    const text = `${" ".repeat(30)}rm -rf ${"μακρύ".repeat(20)}`;
    for (const width of [10, 20, 40])
      for (const line of broken(text, width)) expect(cells(line)).toBeLessThanOrEqual(width);
    expect(broken(text, 20).join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
  });

  it("go on in the line in which a long one has ended", () => {
    expect(broken("where /a/very/long/place/έργο 1 and more", 14)).toEqual([
      "where",
      "/a/very/long/p",
      "lace/έργο 1",
      "and more",
    ]);
  });
});
