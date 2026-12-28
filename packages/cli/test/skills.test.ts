/**
 * `skills`, `skills lock` and `skills unlock` (plan §7.7, §10.7). The kernel, the memory program and the files are the real ones. stands in: the
 * replay server, for a real model.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { estimateTokens } from "../../runtime/src/index.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

const FIX = "skill.fix-failing-test";
const ROOT = resolve(import.meta.dirname, "../../..");
let shop: Workshop;
/** What the owner has switched on looks at the tasks that have ended. */
const observed = () =>
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "harness_evolve", "observe", "--app-home", shop.at.home],
    { cwd: ROOT },
  );
/** Sends the skill `fix-failing-test` along: its words fit. */
const GOAL = "Ένα τεστ αποτυγχάνει, φτιάξε το";

const written = (place: string, head: string) => {
  mkdirSync(dirname(place), { recursive: true });
  writeFileSync(place, `---\n${head}\n---\nThe text.\n`);
};

/** A project with two skills, and a model that says `turns`. */
async function scene() {
  const server = await shop.scene([says(text("Έτοιμο."))]);
  const project = join(shop.root, ".agents", "skills");
  written(join(project, "deploy", "SKILL.md"), "name: deploy\ndescription: Puts it live.");
  written(
    join(project, "hidden", "SKILL.md"),
    "name: hidden\ndescription: Only by name.\ndisable-model-invocation: true",
  );
  return server.player;
}

beforeAll(async () => {
  shop = await Workshop.open();
  written(join(shop.at.home, "skills", "mine", "SKILL.md"), "name: mine\ndescription: My own.");
});
beforeEach(async () => {
  await scene();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

interface Row {
  readonly skill: string;
  readonly name: string;
  readonly source: string;
  readonly is_locked: boolean;
  readonly line_tokens: number;
  readonly uses: number | null;
  readonly last_used_utc: string | null;
}
async function listed(): Promise<{ counts_use: boolean; skills: Row[] }> {
  const said = await shop.cli(["skills", "--json"]);
  expect(said.exit, flat(said)).toBe(0);
  return said.json() as { counts_use: boolean; skills: Row[] };
}
const rowOf = async (skill: string) => (await listed()).skills.find((one) => one.skill === skill);

describe("skills", () => {
  it("names each skill with where it is from, and what its line costs in every request", async () => {
    const { skills } = await listed();
    expect(skills.map(({ name, source }) => [name, source])).toEqual([
      ["deploy", "project"],
      ["hidden", "project"],
      ["mine", "own"],
      ...["commit-message", "find-cause", "fix-failing-test", "greek-text"].map((name) => [
        name,
        "harness",
      ]),
      ...["refactor-safely", "review-diff", "slow-command", "update-dependency"].map((name) => [
        name,
        "harness",
      ]),
    ]);
    // The line that a run really sends (`skillList`).
    const line = "- deploy: Puts it live. (read .agents/skills/deploy/SKILL.md first)\n";
    expect(skills.map(({ line_tokens }) => line_tokens)).toEqual([
      estimateTokens(Buffer.byteLength(line)),
      ...Array(skills.length - 1).fill(0),
    ]);
    const player = await scene();
    await shop.cli(["run", "Γεια", "-m", "plan"]);
    expect(JSON.stringify(player.requests[0]?.request)).toContain(line.trimEnd());
  });

  it("does not say that nobody has used one as long as nobody counts", async () => {
    const { counts_use, skills } = await listed();
    expect([counts_use, ...new Set(skills.map(({ uses }) => uses))]).toEqual([false, null]);
    const { out } = await shop.cli(["skills"], { columns: 100 });
    expect(out).toContain("flags set evolve.observe on");
    expect(out).not.toContain("never");
  });

  it("says when each was last used, and which was never", async () => {
    for (const flag of ["evolve.observe", "skills.fitting"])
      expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
    expect((await shop.cli(["run", GOAL])).exit).toBeLessThan(2);
    observed();
    const used = await rowOf(FIX);
    expect(used).toMatchObject({ uses: 1, last_used_utc: expect.stringMatching(/^20\d\d-/) });
    expect(await rowOf("skill.commit-message")).toMatchObject({ uses: 0, last_used_utc: null });
    // The harness opens it nowhere by itself, so it cannot know.
    expect(await rowOf("project.agents.deploy")).toMatchObject({ uses: null });
    const { out } = await shop.cli(["skills"], { columns: 100 });
    expect(out).toMatch(/fix-failing-test +harness +no line +20\d\d-\d\d-\d\d \d\d:\d\d, once/);
    expect(out).toMatch(/commit-message +harness +no line +never used/);
    expect(out).toMatch(/deploy +project +\d+ tokens +not counted/);
  });

  it("stays readable in 40 columns, in Greek, and without the signs that a file has hidden", async () => {
    written(
      join(shop.root, ".claude", "skills", "odd", "SKILL.md"),
      'name: odd\ndescription: "one\\u202e two"',
    );
    const narrow = await shop.cli(["skills"], {
      columns: 40,
      env: { ...shop.env, LANG: "el_GR.UTF-8" },
    });
    expect(narrow.out).toMatch(/δεν μετριέται/);
    expect(narrow.out).not.toMatch(/\u202e/);
    for (const line of narrow.out.split("\n")) expect([...line].length, line).toBeLessThan(41);
  });
});

describe("skills lock", () => {
  it("keeps the harness from proposing a change, until it is unlocked", async () => {
    const locked = await shop.cli(["skills", "lock", "fix-failing-test"]);
    expect(locked.exit, flat(locked)).toBe(0);
    expect(locked.out).toMatch(/fix-failing-test is locked.*skills unlock fix-failing-test/s);
    expect(await rowOf(FIX)).toMatchObject({ is_locked: true });
    expect((await shop.cli(["skills"], { columns: 100 })).out).toMatch(/fix-failing-test.*locked/);
    const { items } = await shop.at.system.call("ledger.organ_accounts", { limit: 200 });
    expect(items.filter(({ pinned }) => pinned).map(({ organ_id }) => organ_id)).toEqual([FIX]);

    const free = await shop.cli(["skills", "unlock", FIX, "--json"]);
    expect([free.exit, free.json()]).toEqual([0, { skill: FIX, is_locked: false }]);
    expect(await rowOf(FIX)).toMatchObject({ is_locked: false });
  });

  it("says no to a name that nobody has, and to a file that the harness never changes", async () => {
    const wrong = await shop.cli(["skills", "lock", "fix-faling-test"]);
    expect([wrong.exit, flat(wrong)]).toEqual([2, expect.stringContaining("fix-failing-test")]);
    for (const [name, whose] of [
      ["deploy", /file of this project/],
      ["mine", /file of your own/],
    ] as const) {
      const file = await shop.cli(["skills", "lock", name]);
      expect(file.exit).toBe(2);
      expect(flat(file)).toMatch(whose);
      expect(flat(file)).toContain("never changes it");
    }
  });
});

it("is a page of the interface too", async () => {
  const at = new Opened(shop);
  try {
    await at.desk.open(undefined);
    await at.desk.submit("/skills");
    expect(at.of("page").at(-1)?.text).toContain("fix-failing-test");
    await at.desk.submit("/skills lock fix-failing-test");
    expect(at.of("page").at(-1)?.text).toContain("is locked");
    await at.desk.submit("/skills unlock fix-failing-test");
  } finally {
    await at.desk.close(5_000);
  }
});
