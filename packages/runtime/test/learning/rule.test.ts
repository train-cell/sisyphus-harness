import { describe, expect, it } from "vitest";
import type { Expectation, Language, Lesson } from "../../src/learning/lesson.ts";
import { claimOf, claimOfText, relationOf, ruleOf } from "../../src/learning/rule.ts";

const places = ["command"] as const;
const swap = (term: string, but: string): Expectation[] => [
  { kind: "uses", term: but, places },
  { kind: "avoids", term, places, but },
];
const lesson = (
  language: Language,
  expects: Expectation[],
  when: string | null = null,
): Lesson => ({
  language,
  expects,
  when,
});

const RULES: [Lesson, string][] = [
  [lesson("en", swap("npm", "pnpm")), "Use `pnpm`, not `npm`."],
  [lesson("el", swap("npm", "pnpm")), "Χρησιμοποίησε `pnpm`, όχι `npm`."],
  [
    lesson("en", swap("npm", "pnpm"), "When you install packages"),
    "When you install packages: use `pnpm`, not `npm`.",
  ],
  [
    lesson("el", swap("npm", "pnpm"), "όταν εγκαθιστάς πακέτα"),
    "Όταν εγκαθιστάς πακέτα: χρησιμοποίησε `pnpm`, όχι `npm`.",
  ],
  [lesson("en", [{ kind: "avoids", term: "axios", places, but: null }]), "Do not use `axios`."],
  [
    lesson("el", [{ kind: "avoids", term: "axios", places, but: null }]),
    "Μη χρησιμοποιείς `axios`.",
  ],
  [lesson("en", [{ kind: "uses", term: "vitest run", places }]), "Use `vitest run`."],
  [lesson("el", [{ kind: "uses", term: "vitest", places }]), "Χρησιμοποίησε `vitest`."],
  [lesson("en", [{ kind: "leaves", path: "config/app.toml" }]), "Do not change `config/app.toml`."],
  [
    lesson("el", [{ kind: "leaves", path: "config/app.toml" }]),
    "Μην αλλάζεις το `config/app.toml`.",
  ],
  [lesson("en", [{ kind: "changes_only", path: "src/a.ts" }]), "Change only `src/a.ts`."],
  [lesson("el", [{ kind: "changes_only", path: "src/a.ts" }]), "Άλλαζε μόνο το `src/a.ts`."],
  [lesson("en", [{ kind: "answers_in", language: "el" }]), "Answer in Greek."],
  [lesson("el", [{ kind: "answers_in", language: "el" }]), "Απάντα στα ελληνικά."],
  [
    lesson("en", [{ kind: "at_most", count: 1, unit: "sentences" }]),
    "Answer in at most 1 sentence.",
  ],
  [lesson("en", [{ kind: "at_most", count: 5, unit: "lines" }]), "Answer in at most 5 lines."],
  [lesson("el", [{ kind: "at_most", count: 5, unit: "words" }]), "Απάντα σε το πολύ 5 λέξεις."],
];

describe("the text of a rule", () => {
  it.each(RULES)("%# says it in the language of the person", (given, text) => {
    expect(ruleOf(given, null)).toBe(text);
  });

  it.each(RULES)("%# is read back as the same claim", (given, text) => {
    expect(claimOfText(text)).toEqual(claimOf(given));
  });

  it("names the request when the wish was only for this kind of request", () => {
    const short = lesson("en", [{ kind: "at_most", count: 3, unit: "lines" }]);
    expect(ruleOf(short, "Explain the loop.")).toBe(
      "For a request such as “Explain the loop.”: answer in at most 3 lines.",
    );
    expect(ruleOf({ ...short, language: "el" }, "Εξήγησε τον βρόχο.")).toBe(
      "Για ένα αίτημα όπως «Εξήγησε τον βρόχο.»: απάντα σε το πολύ 3 γραμμές.",
    );
  });
});

describe("how two rules stand to each other", () => {
  const claim = (text: string) => claimOfText(text);

  it.each([
    ["Use `pnpm`, not `npm`.", "Χρησιμοποίησε `pnpm`, όχι `npm`.", "same"],
    ["Use `PNPM`, not `npm`.", "use pnpm instead of npm", "same"],
    ["Use `pnpm`, not `npm`.", "Use npm, not pnpm.", "opposite"],
    ["Do not use `npm`.", "Always use npm.", "opposite"],
    ["Use `yarn`, not `pnpm`.", "Use `pnpm`, not `npm`.", "opposite"],
    ["Use `yarn`, not `npm`.", "Use `pnpm`, not `npm`.", "opposite"],
    ["Answer in Greek.", "Απάντα στα αγγλικά.", "opposite"],
    ["Answer in at most 3 lines.", "Answer in at most 9 lines.", "opposite"],
    ["Answer in at most 3 lines.", "Answer in at most 9 words.", "same_subject"],
    ["Use `pnpm`, not `npm`.", "Do not use `npm`.", "same_subject"],
    ["Do not change `a/b.toml`.", "Change only `a/b.toml`.", "opposite"],
    ["Use `pnpm`, not `npm`.", "Use `vitest`, not `jest`.", "none"],
    ["Use `pnpm`, not `npm`.", "Do not change `package.json`.", "none"],
    ["Use `pnpm`, not `npm`.", "Be kind.", "none"],
  ])("%s against %s: %s", (mine, other, relation) => {
    expect(relationOf(claim(mine), claim(other))).toBe(relation);
    if (relation !== "same_subject") {
      expect(relationOf(claim(other), claim(mine))).toBe(relation);
    }
  });

  it("does not take a rule for another case for the opposite", () => {
    const tests = claim("When you write docs: use `npm`, not `pnpm`.");
    expect(relationOf(claim("When you install: use `pnpm`, not `npm`."), tests)).toBe(
      "same_subject",
    );
    expect(relationOf(claim("Use `pnpm`, not `npm`."), tests)).toBe("same_subject");
  });
});
