/**
 * This harness itself as an arm of the Arena, with a real model (plan §11.1, H12): `node evals/arena/ours.ts work|check [--local] [--all-off]
 * --model ID`, or only `program`. The Arena starts it in the work folder of an attempt, with the settings of the arm in the home of the attempt
 * already.
 *
 * `work` starts a kernel of its own, sets the switches as an owner does, gives the words on its standard input to the command `run`, and passes
 * on what that prints. The kernel ends with it, so nothing works on after the attempt. `check` asks no model: before the first attempt it says
 * what is missing, and which program would work. `program` says only that, without a kernel, before each attempt: it has to be the same one.
 *
 * With `--parts DIR --settings DIR` it is an arm of a trial (plan §11.3): what the harness has learned is read from the first folder and from no
 * store, and the settings from the second one, because such an arm is a plain command for the Arena, which lays nothing into its home. It
 * prints what that kind of arm prints: one line for each answer of the model with its counts, and the last words.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { EXIT } from "../../packages/cli/src/exit.ts";
import { type PartShelf, partsIn } from "../../packages/cli/src/parts/in-use.ts";
import { learnedFor } from "../../packages/cli/src/parts/rules.ts";
import { otherVersions } from "../../packages/cli/src/parts/skill.ts";
import { measuredFor } from "../../packages/cli/src/parts/switches.ts";
import { runsOfTask } from "../../packages/cli/src/runs.ts";
import { NOBODY_WAITS, ORIGIN } from "../../packages/cli/src/work/origin.ts";
import { storyOf } from "../../packages/cli/src/work/story.ts";
import { type ContractTypes, parseStrict } from "../../packages/protocol/src/index.ts";
import { ExperimentError } from "../experiments/lib/errors.ts";
import { type Home, openHome } from "../experiments/lib/home.ts";
import { runCommand } from "../experiments/lib/product.ts";
import { storePacks } from "./packs.ts";
import { digestOfProgram } from "./program.ts";
import { type ArmFile, envOfKernel, mustWork, readSwitches, setSwitches } from "./settings.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

interface Typed {
  readonly task: "work" | "check";
  readonly arm: ArmFile;
  readonly allOff: boolean;
  /** The folders of an arm of a trial. */
  readonly settings: string | null;
  readonly parts: string | null;
}

/** `accept-edits`: the work has to stand in the folder that is judged, and nobody is there to ask. */
const WORDS = ["run", "-", "--json", "--mode", "accept-edits", "--no-servers"];
/** The note of the program when it could not look for the skill of a task (`packages/cli/src/parts/skill.ts`, `run-parts.ts`). Its notes come with a bullet. */
const NO_SKILL_LOOK = /no skill was looked for: .*$/m;

function typed(words: readonly string[]): Typed {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      model: { type: "string" },
      local: { type: "boolean", default: false },
      "all-off": { type: "boolean", default: false },
      settings: { type: "string" },
      parts: { type: "string" },
    },
  });
  const [task, ...rest] = positionals;
  const { model, local: isLocal, "all-off": allOff, settings = null, parts = null } = values;
  if ((task !== "work" && task !== "check") || rest.length > 0 || model === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "say work or check, and the model");
  if (parts !== null && (settings === null || allOff))
    throw new ExperimentError("ERR_ARM_USAGE", "--parts needs --settings, and no --all-off");
  return { task, arm: { model, isLocal }, allOff, settings, parts };
}

async function sayProgram(): Promise<void> {
  const said = { program_sha256: await digestOfProgram(process.env) };
  process.stdout.write(`${JSON.stringify(said)}\n`);
}

async function main(words: readonly string[]): Promise<number> {
  if (words.join(" ") === "program") {
    await sayProgram();
    return 0;
  }
  const { task, arm, allOff, settings, parts } = typed(words);
  const { env } = process;
  const appHome = env.APP_HOME;
  if (appHome === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  if (settings !== null) layIn(settings, appHome);
  const switches = readSwitches(appHome);
  const home = await openHome(appHome, await envOfKernel(appHome, env));
  try {
    await setSwitches(home, switches);
    const name = await mustWork(home, arm, interrupt.signal);
    if (task === "check") {
      await sayProgram();
      return 0;
    }
    if (parts !== null) {
      await mustRead(parts, arm.model);
      await storePacks(home, parts);
    }
    return await work(home, name, { isLocal: arm.isLocal, allOff, parts });
  } finally {
    await home.close();
  }
}

/** The places of the settings in a home, as the Arena lays them for its own kind of arm (`python/harness_eval/arena/adapters/ours.py`). */
const PLACES = {
  "models.json": "config/models.json",
  "limits.json": "config/limits.json",
  "flags.json": "arm/flags.json",
} as const;

function layIn(settings: string, appHome: string): void {
  for (const [name, place] of Object.entries(PLACES)) {
    const [from, to] = [join(settings, name), join(appHome, place)];
    if (!existsSync(from)) continue;
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copyFileSync(from, to);
  }
}

/**
 * A run goes on without a part that it cannot read, and says so. In a trial that would be an answer about another version than the one that is
 * judged, so the arm does not begin.
 */
async function mustRead(folder: string, modelId: string): Promise<void> {
  // Each part has a folder of its own in this one, so nobody would look at a skill that lies here itself. An empty folder is the arm without it.
  if (existsSync(join(folder, "SKILL.md")))
    throw new ExperimentError(
      "ERR_ARM_NOT_READY",
      "--parts names a skill itself: give a folder in which it lies as skill.NAME/SKILL.md",
    );
  const shelf = await partsIn(folder);
  const unread: string[] = [];
  const note = (text: string) => unread.push(text);
  await measuredFor({ shelf, modelId, rows: [], note });
  await learnedFor({ shelf, modelId, projectId: "", note });
  await otherVersions(shelf, note);
  await mustBeWholeSkills(shelf, note);
  if (unread.length > 0) throw new ExperimentError("ERR_ARM_NOT_READY", unread.join("; "));
}

/**
 * A skill of a trial is the folder with its SKILL.md: the program that looks for skills passes over any other folder without a word, and so does
 * the task. An organ.json that is not JSON makes the skill damaged as well. A folder that cannot be read at all is said by `otherVersions`.
 */
async function mustBeWholeSkills(shelf: PartShelf, note: (text: string) => void): Promise<void> {
  for (const id of shelf.ids.filter((name) => name.startsWith("skill."))) {
    // intentionally ignored: `otherVersions` has said already why this skill cannot be read
    const part = await shelf.read(id).catch(() => null);
    if (part === null) continue;
    const { files } = part;
    if (!files.has("SKILL.md"))
      note(`${id} cannot be read (no SKILL.md), so this task goes without it`);
    const organ = files.get("organ.json");
    if (organ !== undefined && !isJson(organ))
      note(`${id} cannot be read (organ.json is not JSON), so this task goes without it`);
  }
}

function isJson(bytes: Buffer): boolean {
  try {
    JSON.parse(bytes.toString("utf8"));
    return true;
  } catch {
    // intentionally ignored: a file that is not JSON is the answer `false`
    return false;
  }
}

interface How {
  readonly isLocal: boolean;
  readonly allOff: boolean;
  readonly parts: string | null;
}

/** A run with the version of a trial says that it is measured. The kernel starts the program of a part that nobody has accepted for no other one. */
const asTrial = (parts: string | null) => (parts === null ? {} : { [ORIGIN]: "eval_run" });

/** Its output and its end are those of the program. */
async function work(home: Home, name: string, { isLocal, allOff, parts }: How): Promise<number> {
  const goal = await allOf(process.stdin);
  const words = [
    ...[...WORDS, "--model", name],
    ...(isLocal ? ["--local-only"] : []),
    ...(allOff ? ["--all-off"] : []),
    ...(parts === null ? [] : ["--parts", parts]),
  ];
  const { out, notes, exit } = await runCommand(words, {
    ...{
      goal,
      env: { ...process.env, APP_HOME: home.path, [NOBODY_WAITS]: "1", ...asTrial(parts) },
    },
    ...{ cwd: process.cwd(), signal: interrupt.signal },
  });
  process.stderr.write(notes);
  if (parts !== null) {
    // A look for the skill that failed goes on without it in a person's run. In a trial that would answer about another version.
    const missed = NO_SKILL_LOOK.exec(notes);
    if (missed !== null) throw new ExperimentError("ERR_ARM_NOT_READY", missed[0]);
    return await tellCalls(home, out, exit);
  }
  process.stdout.write(out);
  // Nobody is here to say yes. A run that went on without it has come to its end, and the grader judges what it leaves.
  if (exit === EXIT.personNeeded && hasSucceeded(out)) return EXIT.success;
  return exit ?? 1;
}

function hasSucceeded(out: string): boolean {
  const said = out.trim() === "" ? null : (parseStrict(out) as Record<string, unknown>);
  return said?.terminal_state === "succeeded";
}

/**
 * A run that did not succeed has answered all the same, and the grader judges its work. Without a receipt the program itself has failed, and when
 * the model did not answer that is no word about the part.
 */
async function tellCalls({ system }: Home, out: string, exit: number | null): Promise<number> {
  const said = out.trim() === "" ? null : (parseStrict(out) as Record<string, unknown>);
  const { run_id, answer } = said ?? {};
  if (typeof run_id !== "string") return exit === null || exit === 0 ? 1 : exit;
  if (exit === EXIT.unavailable) return exit;
  const runs = await runsOfTask(system, run_id);
  const stories = await Promise.all(runs.map((run) => storyOf(system, run.run_id)));
  for (const { usage } of stories.flatMap(({ turns }) => turns))
    if (usage !== null) print({ usage: asSent(usage) });
  print({ final_text: typeof answer === "string" ? answer : "" });
  return 0;
}

/** The counts as the dialect `openai_responses` has them. What nobody knows is left out, and stays unknown there. */
function asSent(usage: ContractTypes["Usage"]): object {
  const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens } = usage;
  if (fresh === null || cached === null || output_tokens === null) return {};
  const details = { input_tokens_details: { cached_tokens: cached } };
  return { input_tokens: fresh + cached, ...details, output_tokens };
}

const print = (value: object): boolean => process.stdout.write(`${JSON.stringify(value)}\n`);

async function allOf(stream: AsyncIterable<unknown>): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of stream) pieces.push(piece as Buffer);
  return Buffer.concat(pieces).toString("utf8");
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
}
