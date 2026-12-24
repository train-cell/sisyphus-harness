/** Every sentence that a person sees on WhatsApp stands in one table, Greek and English alike (plan §0 rule 15, M6.4 brief). */
import { describe, expect, it } from "vitest";
import { languageOf, say, WORDS } from "../../src/whatsapp/words.ts";

const GREEK_LETTER = /\p{Script=Greek}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;
const PLACEHOLDER = /\{(\w+)\}/g;
const placeholdersOf = (text: string): string[] =>
  [...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "");

describe("words", () => {
  it("both tables have the same sentences", () => {
    expect(Object.keys(WORDS.el).sort()).toEqual(Object.keys(WORDS.en).sort());
    expect(Object.keys(WORDS.en).length).toBeGreaterThan(20);
  });

  it("every sentence is written, and the Greek one has the same blanks as the English one", () => {
    for (const key of Object.keys(WORDS.en) as (keyof typeof WORDS.en)[]) {
      expect(WORDS.en[key].trim()).not.toBe("");
      expect(WORDS.el[key].trim()).not.toBe("");
      expect(placeholdersOf(WORDS.el[key]).sort()).toEqual(placeholdersOf(WORDS.en[key]).sort());
    }
  });

  it("the Greek table is Greek and the English table has no Greek letters", () => {
    for (const key of Object.keys(WORDS.en) as (keyof typeof WORDS.en)[]) {
      expect(WORDS.el[key]).toMatch(GREEK_LETTER);
      expect(WORDS.en[key]).not.toMatch(GREEK_LETTER);
      expect(WORDS.en[key]).toMatch(LATIN_LETTER);
    }
  });

  it("the language of a message is Greek, English, or both when it has no letters", () => {
    expect(languageOf("Τρέξε τα tests")).toBe("el");
    expect(languageOf("Run the tests")).toBe("en");
    expect(languageOf("🙂 1234")).toBe("both");
  });

  it("a sentence is said in the language of the message that it answers", () => {
    expect(say("cannot_hear", "el")).toBe(WORDS.el.cannot_hear);
    expect(say("cannot_hear", "en")).toBe(WORDS.en.cannot_hear);
    expect(say("cannot_hear", "both")).toBe(`${WORDS.el.cannot_hear}\n${WORDS.en.cannot_hear}`);
  });

  it("a sentence whose blank is not given is refused, so no half sentence goes to a person", () => {
    expect(say("unknown_project", "en", { name: "harness" })).toBe(
      WORDS.en.unknown_project.replace("{name}", "harness"),
    );
    expect(() => say("unknown_project", "en", {})).toThrow(/ERR_WORDS/);
  });
});
