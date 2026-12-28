/**
 * This harness as the arm of a trial (plan §11.3): `evals/arena/ours.ts` with one version of a part. When the version did not reach the model,
 * a proof would compare the harness with itself. The arm, its program and its kernel are the real ones, as the Arena starts them: a plain
 * command with the task on its input and an empty home. stands in: the model, by a replay.
 */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { partsIn } from "../src/parts/in-use.ts";
import { fittingSkill, SKILLS_FLAG } from "../src/parts/skill.ts";
import { MODEL, RULE, ruleOf, SETTING, SWITCHES } from "./support/changes.ts";
import { Workshop } from "./support/workshop.ts";

const ARM = resolve(import.meta.dirname, "../../../evals/arena/ours.ts");
const TASK = "Τι κάνει το έργο;";

let shop: Workshop;
let folder: string;
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "aa-"));
});
afterEach(async () => {
  await closeReplays();
  rmSync(folder, { recursive: true, force: true });
});
afterAll(() => shop.close());

/** What the lasting program lays beside the arm: the model that it works with. */
function settings(): string {
  const place = join(folder, "settings");
  mkdirSync(place);
  copyFileSync(join(shop.at.home, "config/models.json"), join(place, "models.json"));
  const flags = { "context.compaction": true, [SKILLS_FLAG.flag_id]: true };
  writeFileSync(join(place, "flags.json"), JSON.stringify(flags));
  return place;
}

/** The folder that the Arena gives in place of `{part}`. */
function version(line: string): string {
  const place = join(folder, "part");
  mkdirSync(join(place, RULE), { recursive: true });
  for (const [name, said] of Object.entries(ruleOf(line)))
    writeFileSync(join(place, RULE, name), said);
  return place;
}

interface Ended {
  readonly exit: number | null;
  readonly lines: readonly Record<string, unknown>[];
  readonly err: string;
}

async function attempt(words: readonly string[]): Promise<Ended> {
  const [home, work] = ["app_home", "work"].map((one) => join(folder, "run", "attempt", one));
  for (const one of [home, work]) mkdirSync(one as string, { recursive: true, mode: 0o700 });
  const child = spawn(process.execPath, [ARM, "work", "--model", MODEL, "--local", ...words], {
    cwd: work,
    // The PATH of a program that launchd has started: there is no Node in it.
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: folder, TMPDIR: tmpdir(), APP_HOME: home },
  });
  let [out, err] = ["", ""];
  child.stdout.on("data", (piece) => {
    out += piece;
  });
  child.stderr.on("data", (piece) => {
    err += piece;
  });
  child.stdin.end(TASK);
  const exit = await new Promise<number | null>((done) => child.once("close", done));
  const lines = out.split("\n").filter((line) => line !== "");
  return { exit, lines: lines.map((line) => JSON.parse(line)), err };
}

it("one version of a part reaches the model, and each answer of the model is one line with its counts", async () => {
  const server = await shop.modelSays([says(text("Μετράει γραμμές."))]);
  const line = "Διάβασε πρώτα το σφάλμα";
  const done = await attempt(["--settings", settings(), "--parts", version(line)]);
  expect(done.exit, done.err).toBe(0);
  const asked = JSON.stringify(server.player.requests[0]?.request);
  expect(asked).toContain(`- ${line}`);
  expect(asked).toContain(TASK);
  expect(done.lines.map((one) => Object.keys(one))).toEqual([["usage"], ["final_text"]]);
  const [{ usage } = {}, last] = done.lines;
  expect(last).toEqual({ final_text: "Μετράει γραμμές." });
  // This server does not say what its cache has given. Then nobody knows the input, and the arm invents no number for it. The counts of a server
  // that says it come through a whole night in `daemon-night-improve.test.ts`.
  expect(usage).toEqual({});
}, 120_000);

it("a model that does not answer is no answer of the arm", async () => {
  const server = await shop.modelSays([says(text("Nobody hears this."))]);
  const given = ["--settings", settings(), "--parts", version("Διάβασε πρώτα το σφάλμα")];
  await server.close();
  const done = await attempt(given);
  expect(done.exit, done.err).not.toBe(0);
  expect(done.lines).toEqual([]);
}, 120_000);

it.each([
  [SETTING, "compaction.json"],
  [SWITCHES, "flags.json"],
  ["skill.counting-lines", "SKILL.md"],
])(
  "a version of %s that cannot be read is an error of the arm, and never a task that was done without it",
  async (part, file) => {
    const server = await shop.modelSays([says(text("Done without the version."))]);
    const parts = version("Διάβασε πρώτα το σφάλμα");
    mkdirSync(join(parts, part));
    // The settings are damaged. Of a skill nobody may read the file.
    writeFileSync(join(parts, part, file), "{", { mode: part.startsWith("skill.") ? 0 : 0o600 });
    const done = await attempt(["--settings", settings(), "--parts", parts]);
    expect(done.exit, JSON.stringify(done)).not.toBe(0);
    expect(done.err).toContain(`${part} of this trial cannot be read`);
    expect([done.lines, server.player.requests]).toEqual([[], []]);
  },
  120_000,
);

it("when nobody can look for a skill, a task of a person goes on without it, and a trial has an error", async () => {
  // stands in: the program that looks for skills, broken.
  const broken = () => Promise.reject(new Error("the program for skills has ended"));
  const heard: string[] = [];
  const asked = {
    desk: { choose: broken, open: broken, close: async () => {} },
    ...{ goal: TASK, projectId: "p", projectRoot: folder },
    note: (one: string) => heard.push(one),
  };
  const { folder: _, ...stored } = await partsIn(version("Μετράει γραμμές"));
  expect(await fittingSkill({ ...asked, shelf: stored })).toBeNull();
  expect(heard).toEqual(["no skill was looked for: the program for skills has ended"]);
  const shelf = await partsIn(join(folder, "part"));
  await expect(fittingSkill({ ...asked, shelf })).rejects.toThrow("has ended");
});

it("without its settings, or as the baseline without anything learned, it takes no version", async () => {
  await shop.modelSays([says(text("Nobody asks."))]);
  const done = await attempt(["--parts", version("Διάβασε πρώτα το σφάλμα")]);
  expect([done.exit, done.err]).toEqual([1, expect.stringContaining("--parts needs --settings")]);
});
