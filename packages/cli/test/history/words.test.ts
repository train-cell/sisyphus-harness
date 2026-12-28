/** The sentences about the changes of the harness: both languages say the same things, and every code that is written down has its words. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { languageOf } from "../../src/history/language.ts";
import { CODES, reasonText, SENTENCES, SPANS } from "../../src/history/reasons.ts";
import { wordsIn } from "../../src/history/words.ts";

const ROOT = join(import.meta.dirname, "../../../..");

function textsBelow(folder: string, ending: string): string[] {
  return readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(ending))
    .map((name) => readFileSync(join(ROOT, folder, name), "utf8"));
}

describe("the language", () => {
  it("is the one that the person has chosen for this computer", () => {
    expect(languageOf({ LANG: "el_GR.UTF-8" })).toBe("el");
    expect(languageOf({ LANG: "el" })).toBe("el");
    expect(languageOf({ LANG: "en_US.UTF-8", LC_ALL: "el_GR" })).toBe("el");
    expect(languageOf({ LANG: "el_GR.UTF-8", LC_MESSAGES: "en_US" })).toBe("en");
    expect(languageOf({ LANG: "el_GR.UTF-8", LC_ALL: "" })).toBe("el");
    for (const other of ["C", "elx_XX", "de_DE.UTF-8", ""])
      expect(languageOf({ LANG: other })).toBe("en");
    expect(languageOf({})).toBe("en");
  });
});

describe("the reasons", () => {
  it("know every code that the gate and the kernel write", () => {
    const written = [
      ...textsBelow("python/harness_eval/gate", ".py"),
      ...textsBelow("crates/harness-ledger/src/evolution", ".rs"),
      ...textsBelow("crates/harness-kernel/src", ".rs"),
    ].flatMap((text) => text.match(/"(?:REJECT|DEFER|CANARY)_[A-Z0-9_]+"/g) ?? []);
    const codes = [...new Set(written.map((word) => word.slice(1, -1)))];
    expect(codes.length).toBeGreaterThan(35);
    expect(codes.filter((code) => CODES[code] === undefined)).toEqual([]);
  });

  it("know the sentences that the kernel writes, letter by letter", () => {
    const sources = [
      ...textsBelow("crates/harness-ledger/src/evolution", ".rs"),
      ...textsBelow("crates/harness-kernel/src", ".rs"),
      ...textsBelow("python/harness_evolve/propose", "runs.py"),
    ].join("\n");
    // A failure says which one, and not the whole source.
    const isWritten = (sentence: string) =>
      sources.includes(`"${sentence}"`) || sources.includes(`'${sentence}'`);
    const known = [...Object.keys(SENTENCES), ...Object.keys(SPANS)];
    expect(known.filter((sentence) => !isWritten(sentence))).toEqual([]);
    // And the other way round: what ends a change is written in one of these forms.
    const forms = /(?:TooLate\(|let reason = |Reason::\w+ => )\s*"([a-z][^"{]+)"/g;
    const ends = [...sources.matchAll(forms)].map(([, sentence = ""]) => sentence);
    expect(ends.length).toBeGreaterThan(5);
    expect(ends.filter((sentence) => !known.includes(sentence))).toEqual([]);
    const beginnings = ["the sessions with it were worse: {}", "taken back together with {id}"];
    expect(beginnings.filter((sentence) => !isWritten(sentence))).toEqual([]);
  });

  it("say it in the language of the person, and leave a foreign sentence as it is", () => {
    const stored = "REJECT_REGRESSION: a loss of 4% is proven";
    expect(reasonText(stored, "en")).toBe("a loss of 4% is proven");
    expect(reasonText(stored, "el")).toBe("άλλες εργασίες έγιναν χειρότερες");
    expect(reasonText("OWNER_UNDO", "en")).toBe("you took it back");
    expect(reasonText("OWNER_UNDO", "el")).toBe("την αναίρεσες εσύ");
    // A new tool that nobody needs, and one that does not help: a person reads what to make of it.
    const needless = "REJECT_NOTHING_TO_FIX: the examples go right without the change too";
    expect(reasonText(needless, "el")).toBe("τα παραδείγματα βγαίνουν σωστά και χωρίς αυτήν");
    expect(reasonText("REJECT_NOTHING_TO_FIX", "en")).toBe("the examples go right without it too");
    expect(reasonText("REJECT_NOT_FIXED", "el")).toBe("τα παραδείγματά της δεν βγαίνουν σωστά");
    expect(reasonText("REJECT_NOT_FIXED", "en")).toBe("its examples still go wrong");
    const canary = "the sessions with it were worse: CANARY_UNSOLVED, CANARY_ERRORS";
    expect(reasonText(canary, "el")).toBe(
      "οι συνομιλίες με αυτήν πήγαν χειρότερα: περισσότερες εργασίες έμειναν άλυτες, έγιναν περισσότερα λάθη",
    );
    expect(reasonText(canary, "en")).toBe(
      "the sessions with it were worse: more tasks were not solved, there were more errors",
    );
    const few = "too few sessions in 30 days";
    expect(reasonText(few, "el")).toBe("είχες πολύ λίγες συνομιλίες με αυτήν σε 30 μέρες");
    expect(reasonText(few, "en")).toBe("you had too few conversations with it in 30 days");
    expect(reasonText("δεν μου κάνει", "en")).toBe("δεν μου κάνει");
    expect(reasonText("NEW_CODE_OF_TOMORROW: words", "el")).toBe("NEW_CODE_OF_TOMORROW: words");
    expect(reasonText("", "el")).toBe("");
  });
});

/** Every sentence with the place where it stands. A sentence with a gap gets something into it. */
function sentencesIn(value: unknown, at = ""): [string, string][] {
  if (typeof value === "string") return [[at, value]];
  if (typeof value === "function")
    return [2, 1, 0].map((count) => [`${at}(${count})`, String(value(count, count, count, count))]);
  return Object.entries(value as object).flatMap(([name, one]) =>
    sentencesIn(one, `${at}.${name}`),
  );
}

describe("the words", () => {
  it("are there in both languages, and the Greek ones are Greek", () => {
    const [en, el] = [sentencesIn(wordsIn("en")), sentencesIn(wordsIn("el"))];
    expect(el.map(([at]) => at)).toEqual(en.map(([at]) => at));
    expect(el.length).toBeGreaterThan(100);
    // These two are names in Greek, too.
    const names = [".kinds.skill", ".kinds.hook"];
    for (const [at, text] of el) if (!names.includes(at)) expect(text, at).toMatch(/[α-ωά-ώ]/i);
    for (const [at, text] of en) expect(text, at).not.toMatch(/[α-ωά-ώ]/i);
  });

  it("of learning fit into one line of 80 columns, also behind the dot of a note", () => {
    const given = {
      costs: [10, "60.000", "provider/a-model-of-27-b"],
      price: ["10.00"],
      leftOut: [120],
      forReport: ["ERR_APPROVAL_REQUIRED"],
      waitsForRoom: ["the battery is low"],
      noRoom: ["the battery is low"],
      // The place is a path, which is as long as it is.
      isAt: [""],
    };
    for (const language of ["en", "el"] as const)
      for (const [name, word] of Object.entries(wordsIn(language).learn)) {
        const values = (given as Record<string, unknown[]>)[name] ?? [];
        const text =
          typeof word === "string" ? word : (word as (...of: unknown[]) => string)(...values);
        expect([...text].length, `${language} ${name}: ${text}`).toBeLessThanOrEqual(78);
      }
  });

  it("have a name for every check of the gate", () => {
    const [decide = ""] = textsBelow("python/harness_eval/gate", "decide.py");
    const checks = [...decide.matchAll(/(?:passed|failed|left_open)\(\s*"([a-z0-9]+)"/g)];
    const names = [
      ...new Set(checks.map(([, name = ""]) => name)),
      "regression",
      "benefit",
      "cost",
    ];
    expect(names.length).toBeGreaterThan(9);
    for (const language of ["en", "el"] as const)
      expect(Object.keys(wordsIn(language).checks)).toEqual(expect.arrayContaining(names));
  });
});
