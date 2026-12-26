/** The first screen in the texts for people is the one that the program draws, and the guides explain each of its lines (plan H12, H15). */
import { readFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { expect, it } from "vitest";
import { FRAMES } from "../src/art/boulder.ts";
import { startLines } from "../src/art/start.ts";
import { readModels } from "../src/models/settings.ts";
import { answersOf, vitalsOf } from "../src/tui/first.ts";
import { headLine } from "../src/tui/strip.ts";
import { themeOf } from "../src/tui/theme.ts";
import { chooseModel } from "../src/work/provider.ts";
import { facts } from "./tui/support/facts.ts";

const WIDTH = 100;

/** What a person without a model sees in a project with the name of the demo. */
async function firstScreen(): Promise<string> {
  let modelProblem = "";
  try {
    chooseModel(await readModels("/no/such/place"), undefined);
  } catch (error) {
    modelProblem = (error as Error).message;
  }
  const theme = themeOf({ width: WIDTH, colors: "none" });
  const known = facts({
    project: {
      ...facts().project,
      ref: { project_id: "p", root: "/", display_name: "notes-api" },
      changed: [],
    },
    model: null,
    modelProblem,
    kernel: null,
    skills: 0,
    commands: 0,
    hooks: { approved: 0, all: 2 },
    demo: `${BRAND.command} demo --offline`,
  });
  const place = { project: "notes-api", branch: "main", mode: "ask", model: null } as const;
  const lines = startLines({
    vitals: vitalsOf(known),
    answers: answersOf(known, 0),
    persona: null,
    width: WIDTH,
    rows: 40,
    hasArt: true,
    frame: FRAMES - 1,
    theme,
  });
  const head = headLine({ ...place, isLocal: false, isBackground: false }, theme);
  return [head, ...lines].map((line) => line.trimEnd()).join("\n");
}

it.each(["README.md", "README.el.md"])(
  "%s shows the first screen as the program draws it",
  async (name) => {
    const text = readFileSync(new URL(`../../../${name}`, import.meta.url), "utf8");
    const [, picture] = /^```text\n(notes-api · main[\s\S]*?)\n```$/mu.exec(text) ?? [];

    expect(picture).toBe(await firstScreen());
  },
);

it.each([
  ["USE.md", "## 6. Read the first screen"],
  ["GREEK.md", "## 6. Τι βλέπεις στην οθόνη"],
])("%s explains the four lines in their order", (name, heading) => {
  const guide = readFileSync(new URL(`../../../docs/guides/${name}`, import.meta.url), "utf8");
  const [, rest = ""] = guide.split(`${heading}\n`);
  const [section = ""] = rest.split("\n## ");

  const explained = [...section.matchAll(/^\| `([^`]+)` \| \S/gmu)].map(([, line]) => line);

  expect(explained).toEqual(answersOf(facts(), 0).map((row) => row.name));
});
