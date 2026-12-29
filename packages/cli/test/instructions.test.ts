/** `instructions`: what the files for the AI cost in every request, and what in them helps little (f-more §6). Real files, by rules, without a model. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
const shops: Workshop[] = [];
beforeEach(async () => {
  shop = await Workshop.open();
  shops.push(shop);
  await shop.scene([says(text("Κανείς δεν ρωτά."))]);
});
afterAll(async () => {
  for (const one of shops) await one.close();
});

const put = (path: string, ...lines: string[]) => {
  mkdirSync(dirname(shop.inProject(path)), { recursive: true });
  writeFileSync(shop.inProject(path), `${lines.join("\n")}\n`);
};
interface Place {
  readonly path: string;
  readonly line: number;
}
interface Said {
  readonly tokens: number;
  readonly files: readonly { readonly path: string; readonly tokens: number }[];
  readonly skills: { readonly count: number; readonly tokens: number };
  readonly findings: readonly (Place & {
    readonly kind: string;
    readonly text: string;
    readonly other: Place | null;
  })[];
}
const look = async () => {
  const said = await shop.cli(["instructions", "--json"]);
  expect(said.exit, said.err).toBe(0);
  return said.json() as Said;
};
const found = ({ findings }: Said, kind: string) =>
  findings
    .filter((one) => one.kind === kind)
    .map(({ path, line, other }) => [
      `${path}:${line}`,
      other === null ? null : `${other.path}:${other.line}`,
    ]);

describe("instructions", () => {
  it("counts each file that stands in front of every request, those of the person too", async () => {
    put("AGENTS.md", "Write short sentences.", "", "Run the tests.");
    put("CLAUDE.md", "x".repeat(3_000));
    const own = join(shop.at.home, "instructions");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "mine.md"), "Answer in Greek.\n");
    // A skill of the person reaches a task by its name only, so no request has it in a list.
    mkdirSync(join(shop.at.home, "skills", "own"), { recursive: true });
    const skill = "---\nname: own\ndescription: own work\n---\nWork.\n";
    writeFileSync(join(shop.at.home, "skills", "own", "SKILL.md"), skill);
    const said = await look();
    expect(said.skills).toEqual({ count: 0, tokens: 0 });
    expect(said.files.map(({ path }) => path)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      join(own, "mine.md"),
    ]);
    expect(said.files[1]?.tokens).toBe(1_000);
    expect(said.tokens).toBe(said.files.reduce((sum, { tokens }) => sum + tokens, 0));
    expect(said.findings).toEqual([]);
    const human = await shop.cli(["instructions"]);
    expect(human.out).toMatch(/CLAUDE\.md\s+1 line\s+1,000/);
    expect(human.out).toContain("Nothing in them stands out.");
  });

  it("finds what is said twice, in other marks and capitals too, and leaves headings and code alone", async () => {
    put(
      "AGENTS.md",
      "# How we work together here",
      "- Run the whole test suite before you commit.",
      "Μην αλλάζεις ποτέ τα αρχεία της βάσης.",
      "```sh",
      "pnpm install --frozen-lockfile now",
      "```",
    );
    put(
      "CLAUDE.md",
      "# How we work together here",
      "",
      "Speak plainly. *Run the whole test suite before you COMMIT!*",
      "2. ΜΗΝ ΑΛΛΑΖΕΙΣ ΠΟΤΕ ΤΑ ΑΡΧΕΙΑ ΤΗΣ ΒΑΣΗΣ",
      "```sh",
      "pnpm install --frozen-lockfile now",
      "```",
    );
    const said = await look();
    expect(found(said, "twice")).toEqual([
      ["CLAUDE.md:3", "AGENTS.md:2"],
      ["CLAUDE.md:4", "AGENTS.md:3"],
    ]);
    expect(said.findings).toHaveLength(2);
  });

  it("finds a sentence of a skill in the files for every task, but not one that only two skills have", async () => {
    const head = (name: string) => ["---", `name: ${name}`, `description: ${name} work`, "---"];
    put("AGENTS.md", "Sign every package with the key of the team.");
    put(
      ".agents/skills/one/SKILL.md",
      // The head of a skill is no sentence of it, also when it says the same.
      ...[
        "---",
        "name: one",
        "description: One. Sign every package with the key of the team.",
        "---",
      ],
      "Sign every package with the key of the team.",
    );
    put(".agents/skills/two/SKILL.md", ...head("two"), "Ask twice before you delete anything.");
    put(".agents/skills/three/SKILL.md", ...head("three"), "Ask twice before you delete anything.");
    expect(found(await look(), "twice")).toEqual([
      ["AGENTS.md:1", ".agents/skills/one/SKILL.md:5"],
    ]);
  });

  it("finds two orders against each other, by a no and by a number", async () => {
    put(
      "AGENTS.md",
      "- Always use tabs for indentation.",
      "- A line has at most 100 letters.",
      "- Να γράφεις σχόλια στα ελληνικά.",
      "- Απάντησε με παραδείγματα.",
      "- Read section 4.1 of the plan first.",
    );
    put(
      "CLAUDE.md",
      "Never use tabs for indentation",
      "A line has at most 120 letters",
      "Μη γράφεις σχόλια στα ελληνικά.",
      "ΑΠΑΝΤΗΣΕ ΧΩΡΙΣ ΠΑΡΑΔΕΙΓΜΑΤΑ!",
      "Read section 4.2 of the plan first.",
    );
    const said = await look();
    expect(found(said, "against")).toEqual([
      ["CLAUDE.md:1", "AGENTS.md:1"],
      ["CLAUDE.md:2", "AGENTS.md:2"],
      ["CLAUDE.md:3", "AGENTS.md:3"],
      ["CLAUDE.md:4", "AGENTS.md:4"],
    ]);
    expect(found(said, "twice")).toEqual([]);
  });

  it("finds two orders that want another language or another indent for the same thing", async () => {
    put(
      "AGENTS.md",
      "Write comments in Greek.",
      "Always write comments in English.",
      "Γράφε τα σχόλια στα ελληνικά.",
      "Να γράφεις τα μηνύματα στα αγγλικά.",
      "Πάντα γράφε τα σχόλια στα αγγλικά.",
      "Indent with tabs.",
      "Indent with spaces.",
      // None of these is against another one.
      "Answer in Greek.",
      "Never answer in English.",
      "- English",
      "- Greek",
      "Name the files in English.",
      "Name the folders in Greek.",
      "Update the Greek guide.",
      "Update the English guide.",
      "Έλεγξε τα ελληνικά κείμενα.",
      "Έλεγξε τα αγγλικά κείμενα.",
      "Use tabs for the Makefile.",
      "Use spaces for the Makefile.",
      "Write English notes.",
      "Write Greek notes.",
    );
    expect(found(await look(), "against")).toEqual([
      ["AGENTS.md:2", "AGENTS.md:1"],
      ["AGENTS.md:5", "AGENTS.md:3"],
      ["AGENTS.md:7", "AGENTS.md:6"],
      ["AGENTS.md:19", "AGENTS.md:18"],
      ["AGENTS.md:21", "AGENTS.md:20"],
    ]);
  });

  it("finds files and scripts that are named and not there, and takes no other word for one", async () => {
    put("package.json", JSON.stringify({ scripts: { test: "true" } }));
    put("src/a.ts", "");
    put(
      "AGENTS.md",
      "Look at `src/a.ts` and `src/gone.ts`, and at [the plan](docs/plan.md).",
      "Run `npm run test`, then `npm run lint`.",
      "Not files: `origin/main`, `text/html`, `src/*.ts`, `https://a.example/b.ts`, `@scope/name`, `~/x/y.md`, `a/<name>.ts`.",
      "A folder: `src/` and `build/`.",
    );
    // A file is looked for beside the one that names it too.
    put(".claude/more/rules.md", "");
    put(".claude/CLAUDE.md", "See [the rules](more/rules.md).");
    put("docs/CLAUDE.md", "nothing here counts for every request: `src/never.ts`");
    const said = await look();
    expect(said.findings.map(({ kind, line, text: words }) => [kind, line, words])).toEqual([
      ["gone", 1, "src/gone.ts"],
      ["gone", 1, "docs/plan.md"],
      ["gone", 2, "npm run lint"],
      ["gone", 4, "build/"],
    ]);
  });

  it("says what the model never sees because it is too much", async () => {
    put(
      "AGENTS.md",
      ...Array.from({ length: 900 }, (_, at) => `Rule ${at}: ${"word ".repeat(9)}${at}`),
    );
    const names = Array.from({ length: 60 }, (_, at) => `skill-${String(at).padStart(2, "0")}`);
    for (const name of names)
      put(
        `.agents/skills/${name}/SKILL.md`,
        ...[
          "---",
          `name: ${name}`,
          `description: ${name} ${"for a long reason ".repeat(8)}`,
          "---",
          name,
        ],
      );
    const said = await look();
    const [file] = found(said, "unseen");
    expect(file?.[0]).toMatch(/^AGENTS\.md:\d{3}$/);
    const skills = said.findings.filter(({ kind }) => kind === "unlisted");
    expect(skills.length).toBeGreaterThan(5);
    expect(skills.at(-1)?.text).toBe("skill-59");
    const human = await shop.cli(["instructions"]);
    expect(human.out).toMatch(/and \d+ more/);
  });

  it("changes nothing, and obeys no sign of a file", async () => {
    const line = "Use \u001b[31mred\u001b[0m words in `docs/none.md` all the time.";
    put("AGENTS.md", line, line);
    const human = await shop.cli(["instructions"]);
    expect(human.out).not.toContain("\u001b[31m");
    expect(human.out).toContain("docs/none.md");
    expect(readFileSync(shop.inProject("AGENTS.md"), "utf8")).toBe(`${line}\n${line}\n`);
    const none = await shop.cli(["instructions", "--project", join(shop.at.home, "config")]);
    expect(none.exit).toBe(0);
    expect(none.out).toContain("No file here speaks to the AI");
  });
});
