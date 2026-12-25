/**
 * The words of the commands about the overlay. The commands themselves are tried in `python/tests/harness_evolve/overlay`, on a copy of the
 * program that a test may change: they work in the checkout out of which they run, and here that would be the one of this project.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OVERLAY } from "../src/overlay/commands.ts";
import { overlayWords } from "../src/overlay/words.ts";

const FOLDER = join(import.meta.dirname, "../../../python/harness_evolve/overlay");
const EL = overlayWords("el");
const refusals = readFileSync(join(FOLDER, "refusals.py"), "utf8");
const [ofRefusals = "", ofNotes = ""] = refusals.split("NOTES: Final");
/** Each code with the number of names that its English sentence has. */
const codesIn = (text: string) =>
  [...text.matchAll(/^ {4}"(\w+)":((?:.|\n(?! {4}"\w+":|\}))*)/gm)].map(
    ([, code = "", said = ""]) => ({
      code,
      names: Math.max(0, ...[...said.matchAll(/\{(\d)\}+/g)].map(([, at]) => Number(at) + 1)),
      hasAll: said.includes("{all}"),
    }),
  );

describe("the overlay in both languages", () => {
  it.each([
    ["refusal", codesIn(ofRefusals), EL.refused, 25],
    ["note", codesIn(ofNotes), EL.notes, 6],
  ] as const)("has a Greek sentence for each %s of the engine", (_, codes, sentences, least) => {
    expect(codes.length).toBeGreaterThanOrEqual(least);
    expect(Object.keys(sentences).sort()).toEqual(codes.map(({ code }) => code).sort());
    for (const { code, names, hasAll } of codes) {
      const about = ["πρώτο", "δεύτερο", "τρίτο"].slice(0, hasAll ? 3 : names);
      const said = sentences[code]?.(about) ?? "";
      expect(said, code).toMatch(/[α-ω]{3}/);
      expect(said, code).not.toContain("undefined");
      // What only a program can read may stay out of the sentence: a state, or the name of an error in Python.
      const [first] = about;
      if (first !== undefined) expect(said, code).toContain(first);
    }
  });

  it("uses no code that has no sentence", () => {
    const known = new Set([...codesIn(ofRefusals), ...codesIn(ofNotes)].map(({ code }) => code));
    const used = readdirSync(FOLDER)
      .filter((name) => name.endsWith(".py"))
      .flatMap((name) => [
        ...readFileSync(join(FOLDER, name), "utf8").matchAll(
          /(?:Refused\(|super\(\).__init__\(|notes\.add\()\s*"(\w+)"/g,
        ),
      ])
      .map(([, code = ""]) => code);
    expect(new Set(used).size).toBeGreaterThan(25);
    expect(used.filter((code) => !known.has(code))).toEqual([]);
  });

  it("names many files without filling the screen", () => {
    const names = Array.from({ length: 12 }, (_, at) => `f${at}.ts`);
    expect(EL.refused.ERR_HUMAN_DRIFT_OPEN?.(names)).toMatch(/f9\.ts και άλλα 2$/);
    expect(overlayWords("en").edits(names)).toMatch(/^12 files .* f9\.ts and 2 more$/);
  });

  it("says in the help of each command that it asks, and how it is told not to", () => {
    const acts = OVERLAY.filter(({ name }) => name !== "overlay");
    const names = ["begin", "take", "drop", "update", "back"].map((one) => `overlay ${one}`);
    expect(acts.map(({ name }) => name)).toEqual(names);
    for (const { help, options } of acts) {
      expect(options).toHaveProperty("yes");
      expect(help).toContain("--yes");
    }
  });
});
