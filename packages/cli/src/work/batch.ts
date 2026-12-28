/**
 * `run --batch FILE`: the tasks of a file, one after the other or some at once, with one budget for all. Each of them is a run like every
 * other one. What was done is kept in the home folder of the program, so the same command goes on where the last one stopped: a task with a
 * result is not done again, and a run whose program was killed goes on from its record.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import type { ContractTypes, KernelClient, MethodResults } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { type Given, numberOf, textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { freeLock, takeLock } from "../daemon/lock.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode, exitOfError, exitOfRun } from "../exit.ts";
import type { Io } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { Output } from "../output.ts";
import { writePrivate } from "../private-file.ts";
import { hasEnded } from "../runs.ts";
import { batchTable, goesOnText, LEFT, sumText, type TaskTold, taskLine } from "../show/batch.ts";
import { limitsText } from "../show/contract.ts";
import { shareOf, type Used, usedBy } from "./batch-budget.ts";
import { type BatchTask, tasksIn } from "./batch-file.ts";
import { newRunId } from "./begin.ts";
import type { Caps } from "./budget.ts";
import { modeOf } from "./contract.ts";
import { WORKING_OPTIONS } from "./go-on.ts";
import type { LimitWaits } from "./limit-wait.ts";
import { projectAt } from "./project.ts";
import { chooseModel, mustBeUsable } from "./provider.ts";
import { useOfTask } from "./task-use.ts";

export const BATCH_OPTIONS = {
  batch: { type: "string" },
  "at-once": { type: "string" },
  "from-start": { type: "boolean" },
  "stop-at-first": { type: "boolean" },
} as const;

export const BATCH_HELP = `  --batch FILE        the tasks of a file in place of GOAL: one in each line, in words or as {"goal": "…", "mode": "…", "checks": ["…"]},
                      also with "project" and "model" when a task needs its own. One budget is for all of them together. The same command again goes on where it stopped
  --at-once N         so many tasks of the file at once (1). They must change nothing in the same folder: --mode plan or worktree
  --stop-at-first     after a task without success no other one begins
  --from-start        forgets what was done of this file before`;

const MOST_AT_ONCE = 8;
/** They speak of one conversation, one file or one terminal, and a file of tasks has many of them. */
const FOR_ONE_TASK = ["continue", "session", "detach", "image", "answer"];
/** After these ends no other task begins: the next one would come to the same end, or would build on what nobody has looked at. */
const STOPS: readonly number[] = [
  EXIT.budgetExhausted,
  EXIT.unavailable,
  EXIT.reconcile,
  EXIT.interrupted,
];
/** A task with one of these ends has its result. What needed a person or a provider is tried again by the next command. */
const HAS_RESULT: readonly number[] = [EXIT.success, EXIT.failedCheck, EXIT.denied];

interface Result {
  readonly run_id: string;
  readonly state: string;
  readonly reason: string | null;
  readonly exit_code: number;
  readonly tokens: number | null;
  readonly cost_usd: number | null;
  readonly ms: number;
}

/** What is kept of a file. The runs themselves stand in the record. */
interface Kept {
  readonly version: 1;
  /** How long commands have worked on this file, all together. */
  elapsed_ms: number;
  readonly tasks: Record<string, { runs: string[]; result: Result | null }>;
}

/** The two commands that a task goes through. */
export interface BatchRuns {
  readonly run: (on: Invocation) => Promise<ExitCode>;
  readonly resume: (on: Invocation) => Promise<ExitCode>;
}

interface BatchLimits {
  readonly caps: Caps;
  readonly waits: LimitWaits;
}

export async function runBatch(
  on: Invocation,
  name: string,
  limits: BatchLimits,
  runs: BatchRuns,
): Promise<ExitCode> {
  const { given, io, kernel } = on;
  const other = FOR_ONE_TASK.find((option) => given.options[option] !== undefined);
  if (other !== undefined) throw new UsageError(`--${other} is for one task, and not for --batch`);
  if (given.places.length > 0) throw new UsageError("--batch takes the place of GOAL");
  const file = await fileAt(resolve(io.cwd, name));
  const tasks = tasksIn(file.text);
  const atOnce = atOnceIn(given);
  for (const task of tasks) mustFit(task, given, atOnce);
  const { root } = (await projectAt(textOf(given, "project") ?? io.cwd, io.env)).ref;
  const roots = await rootsOf(on, tasks, root);
  const system = await kernel.system();
  const id = createHash("sha256").update(`${file.path}\0${root}`).digest("hex").slice(0, 24);
  const [lock, owner] = [`batch.${id}`, `batch-${randomUUID()}`];
  if (!(await takeLock(system, lock, owner)))
    throw new NotAvailable("another terminal works on the tasks of this file now");
  try {
    const place = join(kernel.appHome, "state", "batches", `${id}.json`);
    if (given.options["from-start"] === true) await rm(place, { force: true });
    const batch = new Batch(on, { name, tasks, atOnce, roots, place, system, ...limits }, runs);
    return await batch.work(await keptAt(place));
  } finally {
    // intentionally ignored: the lock ends with the connection
    await freeLock(system, lock, owner).catch(() => undefined);
  }
}

async function fileAt(path: string): Promise<{ readonly path: string; readonly text: string }> {
  try {
    return { path: await realpath(path), text: await readFile(path, "utf8") };
  } catch (error) {
    throw new UsageError(`the file of --batch cannot be read (${codeOf(error)})`);
  }
}

function atOnceIn(given: Given): number {
  const many = numberOf(given, "at-once") ?? 1;
  if (many < 1 || many > MOST_AT_ONCE)
    throw new UsageError(`--at-once is from 1 to ${MOST_AT_ONCE}`);
  return many;
}

/** Looked at for every task before the first one begins. */
function mustFit(task: BatchTask, given: Given, atOnce: number): void {
  const at = `line ${task.line}: `;
  let mode: ReturnType<typeof modeOf>;
  try {
    mode = modeOf(givenFor(task, given));
  } catch (error) {
    throw new UsageError(`${at}${(error as Error).message}`);
  }
  if (atOnce > 1 && mode !== "plan" && mode !== "worktree")
    throw new UsageError(
      `${at}tasks at once must not work in the same folder. Use --mode worktree, or plan, or leave --at-once out`,
    );
  if (task.checks !== undefined && given.options["no-check"] === true)
    throw new UsageError(`${at}its checks do not go with --no-check`);
}

/** The project of each task, by its number. What a task names itself is looked at before the first one begins. */
async function rootsOf(
  { io, kernel }: Invocation,
  tasks: readonly BatchTask[],
  root: string,
): Promise<ReadonlyMap<number, string>> {
  const roots = new Map<number, string>();
  const models = await readModels(kernel.appHome);
  for (const { number, line, project, model } of tasks) {
    try {
      if (model !== undefined) mustBeUsable(chooseModel(models, model));
      const own = project === undefined ? null : await projectAt(resolve(root, project), io.env);
      roots.set(number, own?.ref.root ?? root);
    } catch (error) {
      if (error instanceof UsageError) throw new UsageError(`line ${line}: ${error.message}`);
      throw error;
    }
  }
  return roots;
}

function givenFor({ goal, mode, checks, model }: BatchTask, given: Given): Given {
  const options = Object.fromEntries(
    // The limits come with the run, as numbers of the whole batch.
    Object.entries(given.options).filter(
      ([name]) => !Object.hasOwn(BATCH_OPTIONS, name) && name !== "timeout",
    ),
  );
  return {
    ...given,
    form: "json",
    places: [goal],
    options: {
      ...options,
      ...(mode === undefined ? {} : { mode }),
      ...(checks === undefined ? {} : { check: checks }),
      ...(model === undefined ? {} : { model }),
    },
  };
}

async function keptAt(place: string): Promise<Kept> {
  try {
    const kept = JSON.parse(await readFile(place, "utf8")) as Partial<Kept> | null;
    const { version, elapsed_ms, tasks } = kept ?? {};
    const isWhole = typeof elapsed_ms === "number" && typeof tasks === "object" && tasks !== null;
    if (version !== 1 || !isWhole) throw new Error("it has another form");
    return { version, elapsed_ms, tasks };
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { version: 1, elapsed_ms: 0, tasks: {} };
    throw new UsageError(
      `what was done of this file cannot be read (${codeOf(error)}). --from-start begins anew`,
    );
  }
}

interface Going extends BatchLimits {
  readonly name: string;
  readonly tasks: readonly BatchTask[];
  readonly atOnce: number;
  /** The project of each task, by its number. */
  readonly roots: ReadonlyMap<number, string>;
  readonly place: string;
  readonly system: KernelClient;
}

type Run = MethodResults["run.get"];
/** What a run says of its end: its receipt, or its one JSON value. */
type Ended = Pick<ContractTypes["ResultReceipt"], "terminal_state" | "state_reason">;

class Batch {
  readonly #on: Invocation;
  readonly #going: Going;
  readonly #runs: BatchRuns;
  #kept: Kept = { version: 1, elapsed_ms: 0, tasks: {} };
  /** By the ID of the run. */
  readonly #used = new Map<string, Used>();
  /** What the running ones may use, by the key of the task. */
  readonly #held = new Map<string, Caps>();
  readonly #isNew = new Set<string>();
  readonly #answers = new Map<string, unknown>();
  #begun = 0;
  #before = 0;
  #saves: Promise<void> = Promise.resolve();
  /** Why no other task begins. */
  #stop: { readonly exit: ExitCode; readonly error?: unknown } | null = null;

  constructor(on: Invocation, going: Going, runs: BatchRuns) {
    this.#on = on;
    this.#going = going;
    this.#runs = runs;
  }

  async work(kept: Kept): Promise<ExitCode> {
    const { output, look, io } = this.#on;
    const { tasks, atOnce, caps, name } = this.#going;
    this.#kept = kept;
    this.#before = kept.elapsed_ms;
    this.#begun = performance.now();
    for (const { key } of tasks) await this.#settle(key);
    const waiting = tasks.filter(({ key }) => this.#resultOf(key) === null);
    const done = tasks.length - waiting.length;
    output.note(
      look.quiet(
        `· ${tasks.length} tasks of ${visible(name)}${done === 0 ? "" : `, ${done} of them done before`}, ${atOnce === 1 ? "one after the other" : `${atOnce} at once`}. One budget for all: ${limitsText(caps)}`,
      ),
    );
    const going = new Map<string, Promise<void>>();
    for (;;) {
      while (this.#stop === null && going.size < atOnce && waiting[0] !== undefined) {
        if (io.interrupted.aborted) {
          this.#stop = { exit: EXIT.interrupted };
          break;
        }
        const share = this.#share(Math.min(atOnce - going.size, waiting.length));
        if (share === null) {
          // A running one may give something back.
          if (going.size === 0) this.#stop = { exit: EXIT.budgetExhausted };
          break;
        }
        const task = waiting.shift() as BatchTask;
        this.#held.set(task.key, share);
        const work = this.#one(task, share).finally(() => {
          this.#held.delete(task.key);
          going.delete(task.key);
        });
        going.set(task.key, work);
      }
      if (going.size === 0) break;
      await Promise.race(going.values());
    }
    return this.#tell();
  }

  #share(free: number): Caps | null {
    const { caps } = this.#going;
    const isRunning = new Set(
      [...this.#held.keys()].map((key) => this.#kept.tasks[key]?.runs.at(-1)),
    );
    const used = [...this.#used].filter(([run_id]) => !isRunning.has(run_id));
    const gone = { used: used.map(([, one]) => one), held: [...this.#held.values()] };
    return shareOf(caps, { ...gone, ms: this.#elapsed() }, free);
  }

  #elapsed(): number {
    return this.#before + Math.round(performance.now() - this.#begun);
  }

  #resultOf(key: string): Result | null {
    const result = this.#kept.tasks[key]?.result ?? null;
    return result !== null && HAS_RESULT.includes(result.exit_code) ? result : null;
  }

  /** A task of a command before this one: what it has used, and its result when the program ended before it was written down. */
  async #settle(key: string): Promise<void> {
    const task = this.#kept.tasks[key];
    if (task === undefined) return;
    for (const run_id of task.runs) await this.#count(run_id);
    if (task.result !== null) return;
    const run = await this.#runOf(task.runs.at(-1));
    if (run?.receipt === undefined || run.receipt === null) return;
    const { started_utc, finished_utc } = run.receipt;
    const ms = Math.max(0, Date.parse(finished_utc) - Date.parse(started_utc));
    task.result = await this.#result(run.run_id, run.receipt, exitOfRun(run), ms);
  }

  async #count(run_id: string): Promise<void> {
    const used = await usedBy(this.#going.system, run_id);
    if (used !== null) this.#used.set(run_id, used);
  }

  async #runOf(run_id: string | undefined): Promise<Run | null> {
    if (run_id === undefined) return null;
    try {
      return await this.#going.system.call("run.get", { run_id });
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
  }

  async #result(run_id: string, receipt: Ended, exit_code: number, ms: number): Promise<Result> {
    const { usage } = await useOfTask(this.#going.system, run_id);
    const parts = [usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens];
    const isKnown = parts.some((part) => part !== null && part !== undefined);
    return {
      run_id,
      state: receipt.terminal_state,
      reason: receipt.state_reason ?? null,
      exit_code,
      tokens: isKnown ? parts.reduce<number>((sum, part) => sum + (part ?? 0), 0) : null,
      cost_usd: usage.cost_usd ?? null,
      ms,
    };
  }

  /** One task to its end. It throws nothing: what goes wrong stops the batch, and the others that run come to their end. */
  async #one(task: BatchTask, caps: Caps): Promise<void> {
    const { output, look } = this.#on;
    const { tasks, atOnce, waits } = this.#going;
    const head = `[${task.number}/${tasks.length}]`;
    const goal = visible(task.goal).split("\n")[0] ?? "";
    output.note(look.strong(`${head} ${goal}`));
    const begins = performance.now();
    const caught = new Caught();
    let run_id = newRunId();
    try {
      const kept = this.#kept.tasks[task.key] ?? { runs: [], result: null };
      this.#kept.tasks[task.key] = kept;
      const last = await this.#runOf(kept.runs.at(-1));
      const goesOn = last !== null && !hasEnded(last);
      if (goesOn) run_id = last.run_id;
      else kept.runs.push(run_id);
      kept.result = null;
      // Written before the run begins, so a program that is killed leaves no run behind that nobody knows.
      await this.#save();
      const io = this.#ioFor(task, atOnce > 1);
      const on: Invocation = {
        ...this.#on,
        ...{ io, given: givenFor(task, this.#on.given), assigned: { run_id, caps, waits } },
        output: new Output("json", caught, io.stderr, this.#on.io.env.HOME),
      };
      const exit = goesOn
        ? await this.#runs.resume({ ...on, given: goingOn(on.given, run_id) })
        : await this.#runs.run(withProject(on, this.#going.roots.get(task.number) ?? io.cwd));
      const told = caught.value as (Ended & { readonly answer?: unknown }) | null;
      const run = await this.#runOf(run_id);
      const receipt = told ?? run?.receipt ?? null;
      if (receipt === null) throw new NotAvailable("this task has no receipt");
      const ms = Math.round(performance.now() - begins);
      kept.result = await this.#result(run_id, receipt, exit, ms);
      this.#answers.set(task.key, told?.answer ?? null);
      this.#isNew.add(task.key);
      const isLast = exit !== EXIT.success && this.#on.given.options["stop-at-first"] === true;
      if (isLast || STOPS.includes(exit)) this.#stop ??= { exit };
    } catch (error) {
      const isStopped = error instanceof Interrupted || this.#on.io.interrupted.aborted;
      this.#stop ??= isStopped ? { exit: EXIT.interrupted } : { exit: exitOfError(error), error };
    }
    await this.#count(run_id);
    await this.#save();
    const answer = this.#answers.get(task.key);
    if (typeof answer === "string") output.text(visible(answer));
    const told = this.#toldOf(task);
    if (this.#isNew.has(task.key)) {
      output.text(taskLine(told, tasks.length, look));
      output.event({ type: "task", ...told, answer: answer ?? null });
    }
  }

  /** With several at once nobody can say which one asks at the terminal, so none of them does, and each line has the number of its task. */
  #ioFor({ number }: BatchTask, isOneOfMany: boolean): Io {
    const { io, output } = this.#on;
    if (!isOneOfMany) return io;
    const say = (line: string) => output.note(`[${number}] ${line}`);
    return { ...io, stdin: Readable.from([]), stderr: new Lines(say) };
  }

  #save(): Promise<void> {
    this.#kept.elapsed_ms = this.#elapsed();
    const text = `${JSON.stringify(this.#kept)}\n`;
    const saved = this.#saves.then(() => writePrivate(this.#going.place, text));
    this.#saves = saved.catch(() => undefined); // intentionally ignored: whoever has asked for it hears it
    return saved;
  }

  #toldOf({ number, goal, key }: BatchTask): TaskTold {
    const result = this.#kept.tasks[key]?.result ?? null;
    const nothing = { run_id: null, reason: null, exit_code: null };
    if (result === null)
      return {
        ...{ number, goal, ...nothing, state: LEFT },
        ...{ tokens: null, cost_usd: null, ms: null, before: false },
      };
    return { number, goal, ...result, before: !this.#isNew.has(key) };
  }

  #tell(): ExitCode {
    const { output, look } = this.#on;
    const { tasks, name } = this.#going;
    const told = tasks.map((task) => this.#toldOf(task));
    const { exit, error } = this.#stop ?? {};
    if (error !== undefined && told.every(({ state }) => state === LEFT)) throw error;
    const open = tasks.filter(({ key }) => this.#resultOf(key) === null).length;
    const all = told.map((one, index) => {
      const answer = this.#answers.get(tasks[index]?.key ?? "");
      return { ...one, answer: answer ?? null };
    });
    output.result({ tasks: all, left: open, elapsed_ms: this.#elapsed() }, () =>
      [batchTable(told, look), "", sumText(told)].join("\n"),
    );
    if (exit === EXIT.budgetExhausted)
      output.note(
        look.warn("the budget for all tasks is used up. A larger one lets the rest begin"),
      );
    if (open > 0)
      output.note(
        look.quiet(`· without a result yet: ${open} of ${tasks.length}. ${goesOnText(name)}`),
      );
    if (error !== undefined) throw error;
    if (exit !== undefined) return exit;
    const exits = told.map(({ exit_code }) => exit_code);
    if (exits.every((one) => one === EXIT.success)) return EXIT.success;
    return exits.every((one) => one === EXIT.success || one === EXIT.personNeeded)
      ? EXIT.personNeeded
      : EXIT.failedCheck;
  }
}

/** The project was chosen before the first task began. */
const withProject = (on: Invocation, root: string): Invocation => ({
  ...on,
  given: { ...on.given, options: { ...on.given.options, project: root } },
});

/** For `resume`, which takes fewer options. */
const goingOn = (given: Given, run_id: string): Given => ({
  ...given,
  places: [run_id],
  options: Object.fromEntries(
    Object.entries(given.options).filter(
      ([name]) => name === "model" || Object.hasOwn(WORKING_OPTIONS, name),
    ),
  ),
});

/** The one JSON value of a run. */
class Caught extends Writable {
  #text = "";

  constructor() {
    super({ decodeStrings: false });
  }

  get value(): unknown {
    const text = this.#text.trim();
    return text === "" ? null : JSON.parse(text);
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.#text += piece.toString();
    done();
  }
}

/** Hands on whole lines. */
class Lines extends Writable {
  #rest = "";
  readonly #say: (line: string) => void;

  constructor(say: (line: string) => void) {
    super({ decodeStrings: false });
    this.#say = say;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    const lines = `${this.#rest}${piece.toString()}`.split("\n");
    this.#rest = lines.pop() ?? "";
    for (const line of lines) if (line !== "") this.#say(line);
    done();
  }
}
