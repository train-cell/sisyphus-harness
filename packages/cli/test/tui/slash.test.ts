/** The commands of the message line: one table, and what the project and the person have beside it (plan §7.7, §14). */
import { BRAND } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../../src/commands.ts";
import { asTyped, completionsOf, helpText, SLASH, slashIn } from "../../src/tui/slash.ts";

describe("the table of commands", () => {
  it("has each name once, in small letters, with a sentence", () => {
    const names = SLASH.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    for (const { name, summary } of SLASH) {
      expect(name).toMatch(/^[a-z]+(?: [a-z]+)?$/);
      expect(summary).not.toBe("");
    }
  });

  it("has everything that the brief names", () => {
    const names = SLASH.map(({ name }) => name);
    const wanted =
      "project runs review explain inspect fork model mode budget help quit diff plan resume";
    expect(names).toEqual(expect.arrayContaining(wanted.split(" ")));
  });

  it("takes its commands from the command line and names none that is not there", () => {
    const known = COMMANDS.map(({ name }) => name);
    const used = SLASH.flatMap(({ from }) => (from === undefined ? [] : [from.name]));
    expect(used.length).toBeGreaterThan(5);
    for (const name of used) expect(known).toContain(name);
  });

  it("is all in the help, with the keys, at every width", () => {
    for (const width of [40, 80]) {
      const text = helpText(width);
      for (const { name } of SLASH) expect(text).toContain(`/${name}`);
      expect(text).toContain("Tab");
      for (const line of text.split("\n")) expect([...line].length).toBeLessThanOrEqual(width);
    }
  });
});

describe("words that begin with a stroke", () => {
  it("are the longest name of the table that fits, and what comes after it", () => {
    expect(slashIn("/models find 8080")).toMatchObject({
      command: { name: "models find" },
      words: ["8080"],
    });
    expect(slashIn("/models")).toMatchObject({ command: { name: "models" }, words: [] });
    expect(slashIn("  /review  last ")).toMatchObject({
      command: { name: "review" },
      words: ["last"],
    });
    expect(slashIn('/queue  μετά  "τρέξε τα τεστ"')).toMatchObject({
      command: { name: "queue" },
      words: ["μετά", "τρέξε τα τεστ"],
      rest: 'μετά  "τρέξε τα τεστ"',
    });
  });

  it("are a goal when the table does not know them, as with a path or a text of the project", () => {
    for (const goal of [
      "/Users/example/a.txt is wrong",
      "/deploy now",
      "/project:review it",
      "/",
      "review",
    ])
      expect(slashIn(goal)).toBeNull();
  });
});

describe("what the command line advises", () => {
  it.each([
    [`Follow it with: ${BRAND.command} watch 831cc7039c51`, "Follow it with: /watch 831cc7039c51"],
    [`See: ${BRAND.command} models`, "See: /models"],
    [`the newest: ${BRAND.command} history`, "the newest: /history"],
    [`ask with ${BRAND.command} models find abc`, "ask with /models find abc"],
    [
      "Go into the project, or name it with --project",
      "Go into the project, or name it with /project",
    ],
    ['--mode is ask, plan, not "x"', '/mode is ask, plan, not "x"'],
  ])("is said in the words of the message line: %s", (said, typed) => {
    expect(asTyped(said)).toBe(typed);
  });

  it("stays as it is when the message line has no such command", () => {
    for (const said of [
      `${BRAND.command} demo --offline`,
      `${BRAND.command} sandbox open`,
      `${BRAND.command} runs`,
      '--max-turns takes a whole number, not "no"',
      "--projects",
    ])
      expect(asTyped(said)).toBe(said);
  });
});

describe("what is offered while somebody types", () => {
  it("has the texts of the project by their own names, and with their home when the name is taken", () => {
    const offered = completionsOf([
      { name: "ανάπτυξη", description: "βγάζει έκδοση", home: "project" },
      { name: "review", description: "own review", home: "own" },
      { name: "twice", description: "a", home: "project" },
      { name: "twice", description: "b", home: "own" },
    ]);
    const names = offered.map(({ name }) => name);
    expect(names).toContain("ανάπτυξη");
    expect(names).toContain("own:review");
    expect(names.filter((name) => name === "review")).toHaveLength(1);
    expect(names).toEqual(expect.arrayContaining(["project:twice", "own:twice"]));
    expect(names).not.toContain("twice");
  });
});
