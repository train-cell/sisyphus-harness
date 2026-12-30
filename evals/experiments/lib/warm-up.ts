/**
 * A record of earlier work (plan §11.6 E3). The program trusts a small model only with a kind of task that it has often finished before. So
 * an experiment about that choice begins with a home in which this has happened: real runs of the program, on tasks that no attempt gets.
 * They are written down once as a pattern, and `{n}` in it is the number of the run.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EXIT } from "../../../packages/cli/src/exit.ts";
import { type Cassette, parseCassette } from "../../../packages/testkit/src/index.ts";
import { type ModelAccount, modelsOf } from "./account.ts";
import { ExperimentError } from "./errors.ts";
import type { Home } from "./home.ts";
import type { Live } from "./live.ts";
import type { PlayedCall } from "./model-server.ts";
import { callsOf, nameOf, type Servers, setUp, startModels } from "./models.ts";
import { runProduct } from "./product.ts";
import { invalid, members, objectIn, type SharedSettings, texts } from "./settings.ts";

export const FORMAT = "warm_up/1";

/** One kind of task, and how often it is done. */
export interface Pattern {
  readonly name: string;
  readonly times: number;
  readonly model: string;
  readonly goal: string;
  readonly files: Readonly<Record<string, string>>;
  readonly checks: readonly string[];
  readonly turns: unknown;
}

export interface WarmUpAccount {
  readonly runs: number;
  /** Runs whose checks passed. */
  readonly finished: number;
  readonly elapsed_ms: number;
  readonly models: Readonly<Record<string, ModelAccount>>;
}

export function readWarmUp(path: string): readonly Pattern[] {
  const { format, patterns } = objectIn(path);
  if (format !== FORMAT || !Array.isArray(patterns)) throw invalid(`the warm-up is not ${FORMAT}`);
  return patterns.map((value: unknown) => {
    const one = members(value, "a pattern of the warm-up");
    const { name, times, model, goal, turns } = one;
    if (!Number.isSafeInteger(times) || Number(times) < 1)
      throw invalid("times of a pattern is a number from 1 on");
    if (typeof name !== "string" || typeof model !== "string" || typeof goal !== "string")
      throw invalid("a pattern has a name, a model and a goal");
    const files = members(one.files, `${name}: files`) as Pattern["files"];
    return {
      ...{ name, times: Number(times), model, goal, files, turns },
      checks: texts(one.checks, `${name}: checks`),
    };
  });
}

const numbered = <T>(value: T, n: number): T =>
  JSON.parse(JSON.stringify(value).replaceAll("{n}", String(n))) as T;

export interface WarmUpPlace {
  readonly home: Home;
  readonly settings: SharedSettings;
  /** The models of the person in the place of the played ones. Their files lie in the home already. */
  readonly live?: Live;
  /** The projects of the runs. They are taken away again. */
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal: AbortSignal;
}

/** Does every task of the patterns, one after the other, in `home`. With `only` it is that one, counted from 1. */
export async function warmUp(
  patterns: readonly Pattern[],
  place: WarmUpPlace,
  only: number | null = null,
): Promise<WarmUpAccount> {
  const began = performance.now();
  const calls: PlayedCall[] = [];
  let [runs, finished, at] = [0, 0, 0];
  for (const pattern of patterns)
    for (let n = 1; n <= pattern.times; n += 1) {
      at += 1;
      if (only !== null && only !== at) continue;
      const done = await once(numbered(pattern, n), n, place);
      runs += 1;
      if (done.isFinished) finished += 1;
      calls.push(...done.calls);
    }
  return {
    ...{ runs, finished, elapsed_ms: Math.round(performance.now() - began) },
    models: modelsOf(calls),
  };
}

async function once(
  { name, model, goal, files, checks, turns }: Pattern,
  n: number,
  { home, settings, live, work, env, signal }: WarmUpPlace,
): Promise<{ readonly isFinished: boolean; readonly calls: readonly PlayedCall[] }> {
  const task = `${name}-${n}`;
  const project = projectOf(join(work, task), files, env);
  const cassette: Cassette = parseCassette({
    ...{ cassette_version: 1, name: task, model: { id: model, provider: "played" }, turns },
  });
  const opened: (() => Promise<unknown>)[] = [];
  try {
    // Only one of the models is asked, and the others say so if that is ever wrong.
    const all = new Map([...settings.models.keys()].map((id) => [id, cassette]));
    const servers: Servers =
      live === undefined ? await startModels(settings, { task, models: all }, opened) : new Map();
    if (live === undefined) setUp(home, settings, servers);
    const said = await runProduct(
      [
        ...["run", "-", "--json", "--mode", "accept-edits", "--no-servers"],
        ...["--model", live?.models.get(model) ?? nameOf(model)],
        ...[...checks.flatMap((command) => ["--check", command]), ...(live?.words ?? [])],
      ],
      { goal, env: { ...env, APP_HOME: home.path }, cwd: project, signal },
    );
    const calls = callsOf(servers);
    if (live !== undefined && (said.result === null || said.exit === EXIT.unavailable))
      throw new ExperimentError(
        "ERR_PRODUCT",
        `${task} could not be asked (exit ${said.exit}): ${said.notes.trim().split("\n").at(-1) ?? ""}`,
      );
    if (said.result === null || calls.some((call) => !call.is_recorded || call.model !== model))
      throw new ExperimentError("ERR_RECORDING_GAP", `the warm-up ${task} could not be played`);
    return { isFinished: said.result.terminal_state === "succeeded", calls };
  } finally {
    for (const end of opened.reverse()) await end();
    rmSync(project, { recursive: true, force: true });
  }
}

const AUTHOR = ["-c", "user.name=warm-up", "-c", "user.email=warm-up@example.com"];

function projectOf(root: string, files: Pattern["files"], env: NodeJS.ProcessEnv): string {
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const git = (...words: string[]) =>
    execFileSync("git", ["-C", root, ...AUTHOR, ...words], { env, stdio: "ignore" });
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", "the project");
  return root;
}
