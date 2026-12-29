/**
 * This harness as the arm of a trial (plan §11.3): `evals/arena/ours.ts` with one version of a part. When the version did not reach the model,
 * a proof would compare the harness with itself. The arm, its program and its kernel are the real ones, as the Arena starts them: a plain
 * command with the task on its input and an empty home. stands in: the model, by a replay.
 */
import { spawn } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { SKILLS_FLAG } from "../src/parts/skill.ts";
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
function settings(more: Readonly<Record<string, boolean>> = {}): string {
  const place = join(folder, "settings");
  mkdirSync(place);
  copyFileSync(join(shop.at.home, "config/models.json"), join(place, "models.json"));
  const flags = { "context.compaction": true, [SKILLS_FLAG.flag_id]: true, ...more };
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

async function attempt(words: readonly string[], task: string = TASK): Promise<Ended> {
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
  child.stdin.end(task);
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

it("the folder of one skill in place of a folder with parts is an error of the arm, and an empty folder is none", async () => {
  const server = await shop.modelSays([says(text("Μετράει γραμμές."))]);
  const at = settings();
  const skill = join(folder, "sum-a-list");
  mkdirSync(skill);
  const empty = await attempt(["--settings", at, "--parts", skill]);
  expect(empty.exit, empty.err).toBe(0);
  const asked = server.player.requests.length;
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: sum-a-list\ndescription: Sums a list\n---\nAdd.\n",
  );
  const done = await attempt(["--settings", at, "--parts", skill]);
  expect(done.exit).not.toBe(0);
  expect(done.err).toContain("ERR_ARM_NOT_READY");
  expect(done.err).toContain("skill.NAME");
  expect(server.player.requests).toHaveLength(asked);
}, 120_000);

/** The tools of a pack stand on the shelf where the model looks for them, so a person who uses packs has both switches on. */
const WITH_PACKS = { "tools.deferral": true, "tools.grown": true };
const ECHO = "organ__echo-pack__echo";
/** The model reads the definition of the tool, and then it calls it. */
const callEcho = () => [
  calls(call("e-1", "tool_search"), args({ load: [ECHO] })),
  calls(call("e-2", "tool_search"), args({ call: ECHO, arguments: { text: "Γεια σου" } })),
  says(text("Τέλος.")),
];
function withPack(): string {
  const place = join(folder, "part");
  cpSync(resolve(import.meta.dirname, "parts/fixtures/echo-pack"), join(place, "echo-pack"), {
    recursive: true,
  });
  return place;
}

it("the program of a tool pack that nobody has accepted answers the model, as it would in use", async () => {
  const server = await shop.modelSays(callEcho());
  const done = await attempt(["--settings", settings(WITH_PACKS), "--parts", withPack()]);
  expect(done.exit, done.err).toBe(0);
  const read = server.player.requests
    .at(-1)
    ?.request.messages.filter(({ role }) => role === "tool");
  expect(read?.map((one) => one.text).join("\n")).toContain('{"echo":"Γεια σου"}');
  expect(done.lines.at(-1)).toEqual({ final_text: "Τέλος." });
}, 120_000);

it("a job on offer answers what the model asks about it, as it would in use", async () => {
  const id = "automation-grow-1";
  const tool = `organ__${id}__about_the_job`;
  const templates = resolve(import.meta.dirname, "../../../templates");
  const place = join(folder, "part", id);
  mkdirSync(place, { recursive: true });
  copyFileSync(join(templates, "jobs/entry.mjs"), join(place, "entry.mjs"));
  const manifest = readFileSync(join(templates, "organs/automation_template/organ.json"), "utf8");
  const when = { expression: "0 9 * * 1-5", timezone: "Europe/Athens" };
  const asks = { type: "object", properties: { about: { type: "string" } }, required: ["about"] };
  const files = {
    "organ.json": manifest.replace("automation-template", id),
    "blueprint.json": JSON.stringify({ format: "cron_offer/1", when }),
    "tools.json": JSON.stringify([
      ...[{ name: "about_the_job", description: "Says when it comes.", reads_only: true }].map(
        (one) => ({ ...one, input_schema: { ...asks, additionalProperties: false } }),
      ),
    ]),
  };
  for (const [name, said] of Object.entries(files)) writeFileSync(join(place, name), said);
  const server = await shop.modelSays([
    calls(call("o-1", "tool_search"), args({ load: [tool] })),
    calls(call("o-2", "tool_search"), args({ call: tool, arguments: { about: "time" } })),
    says(text("Στις εννιά.")),
  ]);
  const parts = join(folder, "part");
  const done = await attempt(["--settings", settings(WITH_PACKS), "--parts", parts]);
  expect(done.exit, done.err).toBe(0);
  const read = server.player.requests.at(-1)?.request.messages ?? [];
  expect(read.map((one) => one.text).join("\n")).toContain('{"about":"time","says":"09:00"}');
}, 120_000);

it.each([
  // Then a run goes on without its tools, and says so to a person who is not there.
  ["whose tools cannot be read", "tools.json", (text: string) => text.replace("[", "")],
  [
    "that the store does not take",
    "organ.json",
    (text: string) => text.replace("ring_2b", "ring_2a"),
  ],
])(
  "a tool pack %s is an error of the arm",
  async (_why, file, damaged) => {
    const server = await shop.modelSays([says(text("Done without the version."))]);
    const parts = withPack();
    const place = join(parts, "echo-pack", file);
    writeFileSync(place, damaged(readFileSync(place, "utf8")));
    const done = await attempt(["--settings", settings(WITH_PACKS), "--parts", parts]);
    expect(done.exit, JSON.stringify(done)).not.toBe(0);
    expect(done.err).toContain("ERR_ARM_NOT_READY: echo-pack");
    expect([done.lines, server.player.requests]).toEqual([[], []]);
  },
  120_000,
);

it("a model that does not answer is no answer of the arm", async () => {
  const server = await shop.modelSays([says(text("Nobody hears this."))]);
  const given = ["--settings", settings(), "--parts", version("Διάβασε πρώτα το σφάλμα")];
  await server.close();
  const done = await attempt(given);
  expect(done.exit, done.err).not.toBe(0);
  expect(done.lines).toEqual([]);
}, 120_000);

it.each([
  [SETTING, "compaction.json", 0o600],
  [SWITCHES, "flags.json", 0o600],
  ["skill.counting-lines", "SKILL.md", 0],
  // A skill that can be read, whose organ.json is damaged: the arm must not go on without it.
  ["skill.counting-lines", "organ.json", 0o600],
])(
  "a version of %s that cannot be read (%s) is an error of the arm, and never a task that was done without it",
  async (part, file, mode) => {
    const server = await shop.modelSays([says(text("Done without the version."))]);
    const parts = version("Διάβασε πρώτα το σφάλμα");
    mkdirSync(join(parts, part));
    // The settings are damaged. Of a skill nobody may read the file.
    writeFileSync(join(parts, part, file), "{", { mode });
    const done = await attempt(["--settings", settings(), "--parts", parts]);
    expect(done.exit, JSON.stringify(done)).not.toBe(0);
    expect(done.err).toContain(`${part} cannot be read`);
    expect([done.lines, server.player.requests]).toEqual([[], []]);
  },
  120_000,
);

/** A skill that the program reads: its header, and the words of the skill. */
const SKILL_TEXT =
  "---\nname: counting-lines\ndescription: Counts the lines of a file\n---\nCount the lines.\n";

it("a skill folder without its SKILL.md is an error of the arm, even when its organ.json is read", async () => {
  const server = await shop.modelSays([says(text("Done without the version."))]);
  const parts = version("Διάβασε πρώτα το σφάλμα");
  mkdirSync(join(parts, "skill.counting-lines"));
  writeFileSync(join(parts, "skill.counting-lines", "organ.json"), "{}", { mode: 0o600 });
  const done = await attempt(["--settings", settings(), "--parts", parts]);
  expect(done.exit, done.err).not.toBe(0);
  expect(done.err).toContain("skill.counting-lines cannot be read (no SKILL.md)");
  expect([done.lines, server.player.requests]).toEqual([[], []]);
}, 120_000);

it("a skill whose organ.json is damaged is an error of the arm, though its SKILL.md is read", async () => {
  const server = await shop.modelSays([says(text("Done without the version."))]);
  const parts = version("Διάβασε πρώτα το σφάλμα");
  mkdirSync(join(parts, "skill.counting-lines"));
  writeFileSync(join(parts, "skill.counting-lines", "SKILL.md"), SKILL_TEXT);
  writeFileSync(join(parts, "skill.counting-lines", "organ.json"), "{", { mode: 0o600 });
  const done = await attempt(["--settings", settings(), "--parts", parts]);
  expect(done.exit, done.err).not.toBe(0);
  expect(done.err).toContain("skill.counting-lines cannot be read (organ.json is not JSON)");
  expect([done.lines, server.player.requests]).toEqual([[], []]);
}, 120_000);

it("a skill whose SKILL.md and organ.json can be read goes on, and is not refused", async () => {
  await shop.modelSays([says(text("Done with the skill."))]);
  const parts = version("Διάβασε πρώτα το σφάλμα");
  mkdirSync(join(parts, "skill.counting-lines"));
  writeFileSync(join(parts, "skill.counting-lines", "SKILL.md"), SKILL_TEXT);
  writeFileSync(join(parts, "skill.counting-lines", "organ.json"), "{}", { mode: 0o600 });
  const done = await attempt(["--settings", settings(), "--parts", parts]);
  expect(done.exit, done.err).toBe(0);
  expect(done.err).not.toContain("cannot be read");
}, 120_000);

it("a trial whose skill cannot be looked for is an error of the arm, and never an answer without the skill", async () => {
  // Only a person may call this skill, and the task names it: the program that looks for the skill is refused, and says so on its standard error.
  await shop.modelSays([says(text("Done without the skill."))]);
  const parts = version("Διάβασε πρώτα το σφάλμα");
  mkdirSync(join(parts, "skill.counting-lines"));
  writeFileSync(
    join(parts, "skill.counting-lines", "SKILL.md"),
    SKILL_TEXT.replace("\n---\n", "\ndisable-model-invocation: true\n---\n"),
  );
  writeFileSync(join(parts, "skill.counting-lines", "organ.json"), "{}", { mode: 0o600 });
  // The goal names the skill after its text: a goal that begins with a slash is a command of the project, and never reaches the look.
  const done = await attempt(
    ["--settings", settings(), "--parts", parts],
    `${TASK} /counting-lines`,
  );
  expect(done.exit, done.err).not.toBe(0);
  expect(done.err).toContain("no skill was looked for");
  expect(done.lines).toEqual([]);
}, 120_000);

it("without its settings, or as the baseline without anything learned, it takes no version", async () => {
  await shop.modelSays([says(text("Nobody asks."))]);
  const done = await attempt(["--parts", version("Διάβασε πρώτα το σφάλμα")]);
  expect([done.exit, done.err]).toEqual([1, expect.stringContaining("--parts needs --settings")]);
});
