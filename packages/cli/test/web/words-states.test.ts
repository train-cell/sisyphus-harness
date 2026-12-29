/**
 * The Studio's words and the terminal's do not disagree about a state (plan §10, §14; M7.4 R32). Each state of a change has one text in
 * each language, the terminal's (`packages/cli/src/history/words.ts`, which `approval.ts` reads for its states too). The pages' words are
 * captured where they are made, so the test reads exactly what the pages hold. The ideas table of the Learn pages is the one exception:
 * an idea has its own states, which the terminal does not name, so an idea's "rejected" is not a change's "rejected" (the page says "Not
 * adopted", the terminal "not taken"). That table stays one table, and this test does not read it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { wordsIn } from "../../src/history/words.ts";
import { compared } from "../../src/tui/changes.ts";

// Each `wordsOf(en, el)` call of the pages is kept here, with the two languages it was given.
const made = vi.hoisted(() => [] as { en: unknown; el: unknown }[]);
// stands in: the words of the pages, recorded as each page makes them, so that each pair can be compared with its other language.
vi.mock("../../../../apps/web/src/words/index.ts", () => ({
  wordsOf: (en: unknown, el: unknown) => {
    made.push({ en, el });
    return () => en;
  },
}));
// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const LEARN_WORDS = "../../../../apps/web/src/studio/learn/words.ts";
const HISTORY_WORDS = "../../../../apps/web/src/studio/history/words.ts";

const LANGUAGES = ["en", "el"] as const;

/** Every text of an object, with the keys that lead to it. */
function textsOf(value: unknown, path: readonly string[] = []): [readonly string[], string][] {
  if (typeof value === "string") return [[path, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => textsOf(inner, [...path, key]));
}

/** The ideas' own states, which the terminal does not name (see the header). */
const isIdeaState = (path: readonly string[]) => path.includes("ideas") && path.at(-2) === "state";

describe("the words of the pages and of the terminal", () => {
  beforeAll(async () => {
    await import(LEARN_WORDS);
    await import(HISTORY_WORDS);
  });

  it("the test has the words of the pages", () => {
    // One block of the learn words and four of the history words, at least.
    expect(made.length).toBeGreaterThanOrEqual(5);
  });

  it("each English word of the pages has a Greek one, and the other way round, and none is empty", () => {
    for (const pair of made) {
      const english = textsOf(pair.en);
      const greek = textsOf(pair.el);
      expect(greek.map(([path]) => path.join(".")).sort()).toEqual(
        english.map(([path]) => path.join(".")).sort(),
      );
      for (const [path, text] of [...english, ...greek])
        expect(text.trim(), path.join(".")).not.toBe("");
    }
  });

  it("a file without lines says why in both languages", async () => {
    const keep = mkdtempSync(join(tmpdir(), "he-"));
    try {
      const reasons = await Promise.all(
        ["\0\u0001", ""].map(
          async (text, at) => (await compared(keep, `${at}.bin`, null, text)).why,
        ),
      );
      expect(reasons).toEqual(["it is no text", "it is empty"]);
      for (const language of LANGUAGES) {
        const words = made.map((pair) => pair[language] as { lines?: { whys?: object } });
        const whys = words.find(({ lines }) => lines?.whys !== undefined)?.lines?.whys ?? {};
        for (const reason of reasons) expect(Object.keys(whys)).toContain(reason);
      }
    } finally {
      rmSync(keep, { recursive: true, force: true });
    }
  });

  for (const language of LANGUAGES) {
    it(`no state of a change stands in the pages with another text (${language})`, () => {
      const states: Readonly<Record<string, string>> = wordsIn(language).states;
      const ours = made.flatMap((pair) => textsOf(pair[language]));
      // The scan finds the states' names in the pages, so that a pass is not a scan that found nothing.
      const named = ours.filter(([path]) => Object.hasOwn(states, path.at(-1) ?? ""));
      expect(named.length).toBeGreaterThan(0);
      for (const [path, text] of named) {
        if (isIdeaState(path)) continue;
        expect(text, path.join(".")).toBe(states[path.at(-1) ?? ""]);
      }
    });
  }
});
