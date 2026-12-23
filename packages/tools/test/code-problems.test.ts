/** Which problems an edit has caused (plan §7.1 step 6): the lines of before and after, and the words of the problems. */
import { describe, expect, it } from "vitest";
import { type LineMap, lineMap } from "../src/code-intel/line-map.ts";
import { described, newProblems, type Problem } from "../src/code-intel/problems.ts";

const problem = (line: number, message: string, extra: Partial<Problem> = {}): Problem => ({
  path: "a.ts",
  line,
  column: 1,
  severity: "error",
  source: "ts",
  code: "1",
  message,
  ...extra,
});

/** The new number of a line that nobody has changed, or null. */
const placeIn = (map: LineMap, index: number): number | null => {
  const { first, isSame } = map(index + 1);
  return isSame ? first : null;
};

/** The same row of numbers for the same seed. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % sides;
  };
}

describe("the lines of an old text in the new one", () => {
  it("are found again after any edits, when each line stands in the text once", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const roll = dice(seed);
      const old = Array.from({ length: roll(40) }, (_, index) => `γραμμή ${seed}.${index}`);
      const now: string[] = [];
      const places = old.map((line, index) => {
        if (roll(5) === 0)
          now.push(...Array.from({ length: 1 + roll(3) }, () => `νέα ${roll(1e6)}`));
        if (roll(6) === 0) return null;
        now.push(roll(6) === 0 ? `${line} (${index})` : line);
        return now.at(-1) === line ? now.length : null;
      });
      const map = lineMap(old.join("\n"), now.join("\n"));
      expect([seed, old.map((_, index) => placeIn(map, index))]).toEqual([seed, places]);
      // A line that was changed is one of those between its neighbours.
      for (const [index, line] of old.entries()) {
        const place = now.indexOf(`${line} (${index})`) + 1;
        const { first, last } = map(index + 1);
        if (place > 0) expect([seed, first <= place && place <= last]).toEqual([seed, true]);
      }
    }
  });

  it("are never taken for another content, and never cross each other, when lines repeat", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const roll = dice(seed);
      const text = () =>
        Array.from({ length: roll(30) }, () => ["}", "", "  return x;", "α"][roll(4)]);
      const [old, now] = [text(), text()];
      const map = lineMap(old.join("\n"), now.join("\n"));
      const pairs = old.flatMap((line, index) => {
        const place = placeIn(map, index);
        return place === null ? [] : [{ line, place }];
      });
      expect(pairs.map(({ place }) => now[place - 1])).toEqual(pairs.map(({ line }) => line));
      const places = pairs.map(({ place }) => place);
      expect(places).toEqual([...new Set(places)].sort((a, b) => a - b));
    }
  });
});

describe("the problems that an edit has caused", () => {
  const cases: [string, Problem[], Problem[], string, string, string[]][] = [
    [
      "one that moved down with its line",
      [problem(2, "x")],
      [problem(4, "x")],
      "a\nb",
      "1\n2\na\nb",
      [],
    ],
    ["one in a line that was changed", [problem(1, "x")], [problem(1, "x")], "a\nb", "A\nb", []],
    ["another one in that line", [problem(1, "x")], [problem(1, "y")], "a\nb", "A\nb", ["1 y"]],
    [
      "the same words at a second place",
      [problem(1, "x")],
      [problem(1, "x"), problem(2, "x")],
      "a\nb",
      "a\nB",
      ["2 x"],
    ],
    [
      "the same words again above the old place",
      [problem(2, "x")],
      [problem(1, "x"), problem(2, "x")],
      "a\nb",
      "A\nb",
      ["1 x"],
    ],
    ["one that is gone", [problem(1, "x")], [], "a", "b", []],
    [
      "the same words far away from the line that was changed",
      [problem(1, "x")],
      [problem(5, "x")],
      "a\nb\nc",
      "A\nb\nc\nd\ne",
      ["5 x"],
    ],
    [
      "the same words above a line that is gone",
      [problem(3, "x")],
      [problem(1, "x")],
      "a\nb\nc",
      "A\nb",
      ["1 x"],
    ],
    [
      "one in a line that was changed and moved down",
      [problem(2, "x")],
      [problem(3, "x")],
      "a\nb\nc",
      "a\nneu\nB\nc",
      [],
    ],
    [
      "the same words for another file",
      [problem(1, "x")],
      [problem(1, "x", { path: "b.ts" })],
      "a",
      "a",
      ["1 x"],
    ],
    [
      "an error that was a warning",
      [problem(1, "x", { severity: "warning" })],
      [problem(1, "x")],
      "a",
      "a",
      ["1 x"],
    ],
  ];
  it.each(cases)("%s", (_what, before, after, old, now, expected) => {
    const map = lineMap(old, now);
    const same: LineMap = (line) => ({ first: line, last: line, isSame: true });
    const found = newProblems(before, after, (path) => (path === "a.ts" ? map : same));
    expect(found.map(({ line, message }) => `${line} ${message}`)).toEqual(expected);
  });

  it("are shown in a few short lines, the errors first", () => {
    expect(described([])).toBeNull();
    const warning = problem(1, "προσοχή", { severity: "warning", source: "", code: "" });
    const long = problem(3, `x\n\u001b[31m${"ω".repeat(900)}`);
    const text = described([warning, long, ...Array.from({ length: 15 }, () => problem(9, "y"))]);
    const lines = text?.split("\n") ?? [];
    expect(lines).toHaveLength(12);
    expect(lines[0]).toBe("New problems after this change:");
    expect(lines[1]).toMatch(/^a\.ts:3:1 error \[ts 1\]: x \[31mω+…$/);
    expect(lines[1]?.length).toBeLessThan(340);
    expect([lines.at(-1), text?.includes("προσοχή")]).toEqual(["[and 7 more]", false]);
    expect(described([warning])).toContain("a.ts:1:1 warning: προσοχή");
  });
});
