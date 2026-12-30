/**
 * A skill that the distillation has found (plan §9.4), from its own command to the task that reads it: `learn` says that it waits, `learn yes` puts it
 * into the project, and `skills archive` takes it out. The kernel, the store, the arena and both programs are the real ones; the teacher, the author and
 * the students are scripts (`python/tests/harness_memory/distill_support.py`).
 */
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const ROOT = join(import.meta.dirname, "../../..");
const PYTHON = join(ROOT, ".venv/bin/python");
const ask = promisify(execFile);
const COMMAND = `import json, sys
from pathlib import Path
from tests.harness_memory.distill_support import LEARNS, program
print(json.dumps(program(Path(sys.argv[1]), LEARNS)))`;

const NAME = "sum-a-list";
let shop: Workshop;
let folder: string;
let waits: { artifact_id: string; sha256: string };
/** The words that `learn` prints for it. */
let yes: string[];

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  const wish = { growth_enabled: true, evolution_enabled: true };
  await shop.at.owner.call("guards.set_killswitch", wish);
  folder = join(shop.at.home, "taught");
  const at = { cwd: join(ROOT, "python") };
  const words = JSON.parse((await ask(PYTHON, ["-c", COMMAND, folder], at)).stdout) as string[];
  const done = await ask(PYTHON, [...words.slice(1), "--app-home", shop.at.home], at);
  waits = JSON.parse(done.stdout).waits;
  yes = ["learn", "yes", waits.artifact_id, waits.sha256];
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
beforeEach(() => rmSync(shop.inProject(".agents"), { recursive: true, force: true }));

const own = (file = "SKILL.md") => shop.inProject(`.agents/skills/${NAME}/${file}`);
const person = (answer: string, env: object = {}) => ({
  ...{ isTerminal: true, columns: 200, replies: [["[y/N]", answer]] as const },
  env: { ...shop.env, ...env },
});
const learn = async () => (await shop.cli(["learn"], { columns: 200 })).out;
const isWaiting = async () => (await learn()).includes(yes.join(" "));
/** What the model hears of the skills with the next task. */
async function heard(): Promise<string> {
  const { player } = await shop.modelSays([says(text("Έτοιμο."))]);
  expect((await shop.cli(["run", "What does total do?", "--json"])).exit).toBe(0);
  return player.requests.at(-1)?.request.messages[0]?.text ?? "";
}

describe("a skill that a strong model has taught", () => {
  it("waits where the person looks, and no task reads it before the yes", async () => {
    const said = await learn();
    expect(said).toContain("1 skill that a strong model has taught is not in this project:");
    expect(said).toContain(`${NAME}: Adds numbers of a list.`);
    expect(said).toContain(yes.join(" "));
    expect(await heard()).not.toContain(NAME);

    const no = await shop.cli(yes, person("n"));
    expect([no.exit, existsSync(shop.inProject(".agents"))]).toEqual([3, false]);
    expect(no.screen).toContain(`skills archive ${waits.artifact_id.slice("skill.".length)}`);
    // A program that answers for the person sees no text, so its yes is none.
    const nobody = await shop.cli([...yes, "--json"]);
    expect([nobody.exit, existsSync(shop.inProject(".agents"))]).toEqual([3, false]);
    expect(await isWaiting()).toBe(true);
  });

  it("goes into the project with the yes to its whole text, and the next task has it", async () => {
    const said = await shop.cli(yes, person("y"));
    expect(said.exit, flat(said)).toBe(0);
    const whole = readFileSync(join(folder, "work/round-1/skill/SKILL.md"), "utf8");
    for (const line of whole.split("\n")) expect(said.err).toContain(line);
    // How it was tried and where it comes from stands above the question.
    expect(said.err).toContain("small did the examples in 9 of 9 runs with it, and in 0 of 9");
    expect(said.err).toContain("Taught by teacher, from the run run-1.");
    expect(said.err).toContain("a script and no model");
    expect(said.err).toContain("Words of others came into that run (network)");
    expect(readFileSync(own(), "utf8")).toBe(whole);
    const origin = JSON.parse(readFileSync(own("proposal.json"), "utf8"));
    expect(origin.origin).toMatchObject({ kind: "harness", run_id: "run-1" });
    expect(await heard()).toContain(`(read .agents/skills/${NAME}/SKILL.md first)`);
    expect(await learn()).not.toContain(NAME);
    const again = await shop.cli(yes, person("y"));
    expect([again.exit, again.err]).toEqual([2, expect.stringContaining("already")]);
  });

  it("goes out again with one command, and waits as before", async () => {
    await shop.cli(yes, person("y"));
    const said = await shop.cli(["skills", "archive", NAME], { columns: 200 });
    expect(said.exit, flat(said)).toBe(0);
    expect(said.out).toContain(yes.join(" "));
    expect(existsSync(shop.inProject(`.agents/skills/${NAME}`))).toBe(false);
    expect(await heard()).not.toContain(NAME);
    expect(await isWaiting()).toBe(true);
  });

  it("belongs to the person who has changed it since", async () => {
    await shop.cli(yes, person("y"));
    writeFileSync(own(), `${readFileSync(own(), "utf8")}\nΔικό μου.\n`);
    const said = await shop.cli(["skills", "archive", NAME]);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining("so it is yours")]);
    expect(readFileSync(own(), "utf8")).toContain("Δικό μου.");
    expect(await learn()).not.toContain(NAME);
  });

  it("takes the place of nothing that is there", async () => {
    // Capitals and dashes make no other name.
    const mine = shop.inProject(".agents/skills/mine/SKILL.md");
    mkdirSync(join(mine, ".."), { recursive: true });
    writeFileSync(mine, "---\nname: Sum_A_List\ndescription: Mine.\n---\nText.\n");
    const said = await shop.cli(yes, person("y"));
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining(".agents/skills/mine")]);
    expect(existsSync(own())).toBe(false);
    const listed = await learn();
    expect(listed).toContain("Another skill has its name here: .agents/skills/mine");
    expect(listed).not.toContain(yes.join(" "));
    // The harness takes away nothing of the person because it has the name of one of ours.
    const away = await shop.cli(["skills", "archive", "Sum_A_List"]);
    expect([away.exit, existsSync(mine)]).toEqual([2, true]);
  });

  it("is not written through a link, wherever that one leads", async () => {
    const inside = shop.inProject("other");
    for (const elsewhere of [join(shop.at.home, "elsewhere"), inside]) {
      mkdirSync(elsewhere);
      symlinkSync(elsewhere, shop.inProject(".agents"));
      const said = await shop.cli(yes, person("y"));
      expect([said.exit, readdirSync(elsewhere)], flat(said)).toEqual([expect.any(Number), []]);
      expect(said.exit).not.toBe(0);
      rmSync(shop.inProject(".agents"));
    }
    rmSync(inside, { recursive: true });
  });

  it("counts only with the digest that was shown", async () => {
    const other = [...yes.slice(0, 3), "0".repeat(64)];
    const said = await shop.cli(other, person("y"));
    expect([said.exit, existsSync(own())]).toEqual([2, false]);
  });

  it("is heard of no more after a no for good, and can come back", async () => {
    const short = waits.artifact_id.slice("skill.".length);
    const away = await shop.cli(["skills", "archive", short], person("", { LANG: "el_GR.UTF-8" }));
    expect(away.exit, flat(away)).toBe(0);
    expect(away.out).toContain("μπήκε στην άκρη");
    expect(await learn()).not.toContain(NAME);
    expect((await shop.cli(yes, person("y"))).exit).toBe(2);
    const back = await shop.cli(["skills", "restore", short]);
    expect(back.exit, flat(back)).toBe(0);
    expect(await isWaiting()).toBe(true);
  });
});
