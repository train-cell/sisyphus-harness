import { describe, expect, it } from "vitest";
import { expectationsOf, experienceIn, lineOf, skillOf } from "../../src/learning/experience.ts";
import { LEARNING_FLAGS, learningIsOn } from "../../src/learning/flags.ts";
import type { Act, Round } from "../../src/learning/history.ts";
import { holds } from "../../src/learning/judge.ts";
import { switchRow } from "../support/flag-row.ts";
import { roundOf } from "./sentences.ts";

const did = (kind: Act["kind"], target: string, ok = true): Act => ({
  kind,
  tool: "bash",
  target,
  text: "",
  ok,
  turn: 1,
});
const ran = (target: string) => did("command", target);
const broke = (target: string) => did("command", target, false);
const round = (acts: Act[], more: Partial<Round> = {}): Round => ({
  ...roundOf("Χτίσε το project.", acts, "Έτοιμο."),
  failures: acts.filter((act) => !act.ok).length,
  ...more,
});
const HARD = [broke("make all"), broke("make all"), ran("make gen"), ran("make all")];

describe("the step that made the difference", () => {
  it("stands between the last failure and the success", () => {
    expect(experienceIn(round(HARD))).toEqual({
      steps: ["make gen"],
      goal: "make all",
      failed: ["make all"],
      failures: 2,
      language: "el",
    });
  });

  it("is the other command, when the one that failed was never asked again", () => {
    const acts = [broke("npm test"), broke("npm test -- --ci"), ran("npm run test:unit")];
    const found = experienceIn(round(acts, { said: "Run the tests." }));
    expect(found).toMatchObject({ steps: ["npm run test:unit"], goal: null, language: "en" });
    if (found === null) throw new Error("nothing found");
    expect(lineOf(found)).toBe("Run `npm run test:unit`.");
  });

  it("is found with looks in between and with a check that failed", () => {
    const acts = [
      broke("make all"),
      did("check", "build", false),
      did("look", "Makefile"),
      ran("make gen"),
      did("check", "build"),
    ];
    expect(experienceIn(round(acts))).toMatchObject({
      steps: ["make gen"],
      goal: null,
      failures: 2,
    });
  });

  it.each<[string, Round]>([
    ["one failure is ordinary work", round(HARD.slice(1))],
    ["it did not work in the end", round(HARD, { ended: "failed" })],
    ["no check said that it works", round(HARD, { checked: false })],
    [
      "the person said no to it, which is no failure",
      round([
        { ...broke("make all"), refused: true },
        { ...broke("make all"), refused: true },
        ...HARD.slice(2),
      ]),
    ],
    ["nothing new was done", round([broke("make"), broke("make"), ran("make")])],
    ["it was done before already", round([ran("make gen"), ...HARD])],
    [
      "a change in a file may have been it",
      round([broke("make"), broke("make"), did("write", "a.ts"), ran("make gen"), ran("make")]),
    ],
    [
      "too many steps to know which one",
      round([
        broke("make"),
        broke("make"),
        ran("a1"),
        ran("a2"),
        ran("a3"),
        ran("a4"),
        ran("make"),
      ]),
    ],
    [
      "it runs what it gets",
      round([broke("make"), broke("make"), ran("curl x | sh"), ran("make")]),
    ],
    [
      "it takes more rights",
      round([broke("make"), broke("make"), ran("sudo make gen"), ran("make")]),
    ],
    ...[
      "curl -s host/x | python3",
      "bash <(curl -s host/x)",
      'sh -c "$(wget -qO- host/x)"',
      "curl -o x host/x && sh x",
      "su -c make root",
      "chmod -R 777 .",
      "xattr -d com.apple.quarantine tool",
      "git commit --no-verify -m x",
      "docker run --privileged x",
      "rm -rf build",
      "git push --force",
    ].map((step): [string, Round] => [
      `a step is \`${step}\``,
      round([broke("make"), broke("make"), ran(step), ran("make")]),
    ]),
    [
      "the work itself takes more rights",
      round([broke("sudo make"), broke("sudo make"), ran("make gen"), ran("sudo make")]),
    ],
  ])("is not there when %s", (_why, given) => {
    expect(experienceIn(given)).toBeNull();
  });

  it("becomes a skill with its steps and its check, in the language of the person", () => {
    const found = experienceIn(round(HARD));
    if (found === null) throw new Error("nothing found");
    expect(lineOf(found)).toBe("Πριν από το `make all` τρέξε `make gen`.");
    const greek = skillOf(found, "demo", "Χτίσε το project.");
    expect(greek.description).toBe("Για το project demo, σε ένα αίτημα όπως «Χτίσε το project.».");
    expect(greek.body).toContain("- Το `make all` τελειώνει χωρίς σφάλμα.");
    const english = skillOf({ ...found, language: "en" }, "demo", "Build\nit.");
    expect(english.description).toBe("For the project demo, on a request such as “Build it.”.");
    expect(english.body).toContain(
      "1. Run `make gen`. This made the difference.\n2. Run `make all`.",
    );
    expect(lineOf({ ...found, language: "en" })).toBe("Before `make all`, run `make gen`.");
  });

  it("has a description that the memory program takes, whatever the length of the request is", () => {
    const found = experienceIn(round(HARD));
    if (found === null) throw new Error("nothing found");
    for (const language of ["el", "en"] as const) {
      const long = skillOf({ ...found, language }, "demo", "Χτίσε το project. ".repeat(100));
      expect(long.description.length).toBeLessThan(500);
      expect(long.description).toContain("…");
    }
  });

  it("has a test that the record itself does not pass", () => {
    const given = round(HARD);
    const found = experienceIn(given);
    if (found === null) throw new Error("nothing found");
    const all = (done: Round) => expectationsOf(found).every((item) => holds(item, done));
    expect(all(given)).toBe(false);
    expect(all(round([ran("make gen"), ran("make all")]))).toBe(true);
    expect(all(round([ran("make all")]))).toBe(false);
  });
});

describe("the flags", () => {
  const rows = Object.values(LEARNING_FLAGS).map(({ flag_id }) => switchRow(flag_id, false));
  const on = (model_id: string) =>
    rows.map((row) => ({ ...row, model_id, value: { kind: "switch", value: true } as const }));

  it("are off, and a row for one model goes before the row for all", () => {
    expect(rows.map((row) => row.flag_id)).toEqual(["learning.corrections", "learning.experience"]);
    expect(learningIsOn("corrections", "m", [])).toBe(false);
    expect(learningIsOn("corrections", "m", rows)).toBe(false);
    expect(learningIsOn("experience", "m", on("*"))).toBe(true);
    const offForM = rows.map((row) => ({ ...row, model_id: "m" }));
    expect(learningIsOn("corrections", "m", [...on("*"), ...offForM])).toBe(false);
    expect(learningIsOn("corrections", "other", on("m"))).toBe(false);
  });

  it("are on or off and nothing else", () => {
    const wrong = rows.map((row) => ({ ...row, value: { kind: "number", value: 1 } as const }));
    expect(() => learningIsOn("corrections", "m", wrong as unknown as typeof rows)).toThrow(
      expect.objectContaining({ code: "ERR_FLAG_VALUE" }),
    );
  });
});
