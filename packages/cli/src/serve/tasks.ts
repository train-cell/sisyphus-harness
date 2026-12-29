/**
 * The tasks that another program gives us (`mcp serve`, plan M8.2 and H4). Each of them is `run --detach` with the options that the person gave
 * to this server: the same checks before it, the same rules and the same receipt, and it goes on when the other program is gone.
 *
 * The caller is a stranger. It chooses less than the person allowed and never more: a folder of this project, a mode, a smaller limit. It hears
 * of no run that this server has not begun, and of a question only that somebody has to answer it.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ModeName } from "@harness/acp";
import type { ServedAnswer, ServedTool } from "@harness/mcp";
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import { byForm, visible, wholePiece } from "@harness/tools";
import { readArguments } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { NotAvailable } from "../errors.ts";
import { firstOf, hasEnded, takenOver } from "../runs.ts";
import { limitsText } from "../show/contract.ts";
import { Paper } from "../tui/paper.ts";
import { shareOf, type Used, usedBy } from "../work/batch-budget.ts";
import { newRunId } from "../work/begin.ts";
import type { Caps } from "../work/budget.ts";
import { EVERY_MODEL, isOn, storedFlags } from "../work/flags.ts";
import { lastWords } from "../work/last-words.ts";
import { MCP_SERVE_FLAG } from "./flag.ts";

type Run = ContractTypes["Run"];
type Values = { readonly [name: string]: unknown };

export interface TasksOptions {
  readonly on: Pick<Invocation, "io" | "output" | "kernel" | "look">;
  /** The real path of the project. */
  readonly root: string;
  /** Options of `run` that the person has chosen for every task. */
  readonly words: readonly string[];
  /** What a task may do at most, and what may do less. */
  readonly modes: readonly ModeName[];
  /** For all tasks of this server together. The time is for each. */
  readonly caps: Caps;
  readonly atOnce: number;
}

const MOST_GOAL_LETTERS = 100_000;
const MOST_ANSWER_BYTES = 256 << 10;
/** Less than the minute that a client usually waits for an answer. */
const MOST_WAIT_SECONDS = 50;
const LOOK_EVERY_MS = 500;
/** They work in a place of their own or change nothing, so they can work beside each other. */
const APART: readonly ModeName[] = ["plan", "worktree"];
const WAITS: readonly string[] = ["waiting_input", "waiting_approval", "reconciling"];

interface Task {
  readonly mode: ModeName;
  /** What it may use, until it has ended. */
  held: Caps | null;
  used: Used | null;
}

class Refusal extends Error {}
const answers = (data: Values): ServedAnswer => ({ data });

export class ServedTasks {
  readonly #options: TasksOptions;
  readonly #tasks = new Map<string, Task>();
  #begins: Promise<unknown> = Promise.resolve();

  constructor(options: TasksOptions) {
    this.#options = options;
  }

  get tools(): readonly ServedTool[] {
    const { modes, caps, atOnce } = this.#options;
    const id = { type: "string", description: "The task_id that run_task gave", maxLength: 200 };
    const inWords = (call: ServedTool["call"]): ServedTool["call"] => {
      return async (values, signal) => {
        try {
          return await call(values, signal);
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          return { data: { problem: error.message }, isError: true };
        }
      };
    };
    return [
      {
        name: "run_task",
        description: `Gives a task in this project to ${BRAND.name}, which works on it by itself. Returns a task_id at once. Then ask task_state until it has ended, and task_answer for the result. All tasks together may use ${limitsText(caps)}. ${atOnce === 1 ? "One task works at a time" : `At most ${atOnce} tasks work at once`}.`,
        inputSchema: {
          type: "object",
          properties: {
            goal: {
              type: "string",
              description: "What is to be done, in words",
              minLength: 1,
              maxLength: MOST_GOAL_LETTERS,
            },
            folder: {
              type: "string",
              description:
                "A folder of the project. The task changes nothing outside of it. Without it, the whole project",
              maxLength: 4_096,
            },
            mode: {
              type: "string",
              enum: [...modes],
              description:
                "plan changes nothing, and is what a task gets that names none. ask asks the person before each change, accept-edits changes files, worktree works in a copy on a branch of its own",
            },
            max_cost_usd: { type: "number", minimum: 0, description: "Less money than is left" },
            max_minutes: { type: "integer", minimum: 1, description: "Less time than it may take" },
          },
          required: ["goal"],
          additionalProperties: false,
        },
        call: inWords((values, signal) => this.#inTurn(() => this.#run(values, signal))),
      },
      {
        name: "task_state",
        description:
          "Says whether a task works, waits for a person, or how it has ended. A question can be answered only by the person, in their own program.",
        inputSchema: {
          type: "object",
          properties: {
            task_id: id,
            wait_seconds: {
              type: "integer",
              minimum: 0,
              maximum: MOST_WAIT_SECONDS,
              description: "Waits so long for a task that works to change its state",
            },
          },
          required: ["task_id"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        call: inWords((values, signal) => this.#state(values, signal)),
      },
      {
        name: "task_answer",
        description: "Gives the last words of a task that has ended, and its receipt.",
        inputSchema: {
          type: "object",
          properties: { task_id: id },
          required: ["task_id"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        call: inWords((values) => this.#answer(values)),
      },
    ];
  }

  /** Two calls at once would find the same money. */
  #inTurn<T>(begin: () => Promise<T>): Promise<T> {
    const mine = this.#begins.then(begin);
    this.#begins = mine.catch(() => undefined); // intentionally ignored: whoever has asked for it hears it
    return mine;
  }

  async #run(values: Values, signal: AbortSignal): Promise<ServedAnswer> {
    const { on, root, words, modes } = this.#options;
    const system = await on.kernel.system();
    // The person can switch it off while the other program works.
    await mustServe(system);
    const goal = String(values.goal).trim();
    // A name stands for a text of the person or of the project, and `-` for what comes through the pipe.
    if (goal === "" || goal === "-" || goal.startsWith("/"))
      throw new Refusal("the goal is a text in words, and begins with no /");
    const folder = folderBelow(root, values.folder);
    const mode = (values.mode ?? "plan") as ModeName;
    if (!modes.includes(mode)) throw new Refusal(`the mode is one of ${modes.join(", ")}`);
    const caps = this.#limitsFor(values, await this.#share(system, mode));
    signal.throwIfAborted();
    const run_id = newRunId();
    const task: Task = { mode, held: caps, used: null };
    this.#tasks.set(run_id, task);
    const given = readArguments(run, [
      ...words,
      "--detach",
      // What the caller has written names no file and nothing of a server.
      "--no-attachments",
      `--mode=${mode}`,
      `--project=${root}`,
      ...(folder === "" || mode === "plan" ? [] : [`--scope=${folder}`]),
      "-",
    ]);
    const paper = new Paper({
      ...{ form: "json", stop: signal, io: on.io, kernel: on.kernel, look: on.look, cwd: root },
      onNote: (line) => on.output.note(line),
    });
    try {
      await run.run({ ...paper.invocation(given, goal), assigned: { run_id, caps } });
    } catch (error) {
      // One that is there counts, whatever went wrong after it.
      if ((await runOf(system, run_id)) === null) this.#tasks.delete(run_id);
      throw error;
    }
    return answers({ task_id: run_id, state: "working", mode, folder: folder || "." });
  }

  /** What one more task may use. Throws when nothing is left or when it may not begin now. */
  async #share(system: KernelClient, mode: ModeName): Promise<Caps> {
    const { caps, atOnce } = this.#options;
    for (const [run_id, task] of this.#tasks) {
      if (task.held === null) continue;
      const last = await lastOf(system, run_id);
      if (last !== null && !hasEnded(last)) continue;
      task.used = await usedBy(system, run_id);
      task.held = null;
    }
    const all = [...this.#tasks.values()];
    const working = all.filter(({ held }) => held !== null);
    if (working.length >= atOnce)
      throw new Refusal(
        `${working.length === 1 ? "a task works" : `${working.length} tasks work`} already, and no more may work at once. task_state says when one has ended`,
      );
    if (
      working.length > 0 &&
      [mode, ...working.map((one) => one.mode)].some((one) => !APART.includes(one))
    )
      throw new Refusal(
        "a task that changes this folder works alone. Another one can work beside it only in plan or worktree",
      );
    const used = all.flatMap((task) => task.used ?? []);
    const held = working.flatMap((task) => task.held ?? []);
    const share = shareOf(caps, { used, held, ms: 0 }, atOnce - working.length);
    if (share === null) throw new Refusal("what the person allows for all tasks here is used up");
    return share;
  }

  #limitsFor({ max_cost_usd: cost, max_minutes: minutes }: Values, share: Caps): Caps {
    const less = { ...share };
    if (typeof cost === "number") {
      if (typeof share.max_cost_usd === "number" && cost > share.max_cost_usd)
        throw new Refusal(`max_cost_usd is at most ${share.max_cost_usd} now`);
      less.max_cost_usd = cost;
    }
    if (typeof minutes === "number") {
      const most = share.max_wall_ms ?? null;
      if (most !== null && minutes * 60_000 > most)
        throw new Refusal(`max_minutes is at most ${Math.floor(most / 60_000)}`);
      less.max_wall_ms = minutes * 60_000;
    }
    return less;
  }

  /** The same words for a run of somebody else and for one that is nowhere: nobody learns here which runs there are. */
  async #mine(system: KernelClient, id: unknown): Promise<Run> {
    const run = this.#tasks.has(String(id)) ? await lastOf(system, String(id)) : null;
    if (run === null) throw new Refusal("this server has begun no such task");
    return run;
  }

  async #state(values: Values, signal: AbortSignal): Promise<ServedAnswer> {
    const system = await this.#options.on.kernel.system();
    const until = Date.now() + Number(values.wait_seconds ?? 0) * 1_000;
    for (;;) {
      const state = await stateOf(system, await this.#mine(system, values.task_id));
      const left = until - Date.now();
      if (state !== "working" || left <= 0 || signal.aborted)
        return answers({ task_id: values.task_id, state });
      // intentionally ignored: a stop ends the pause early, and the loop looks at the signal
      await sleep(Math.min(LOOK_EVERY_MS, left), undefined, { signal }).catch(() => undefined);
    }
  }

  async #answer(values: Values): Promise<ServedAnswer> {
    const system = await this.#options.on.kernel.system();
    const last = await this.#mine(system, values.task_id);
    const { receipt } = last;
    if (receipt === undefined)
      throw new Refusal(`the task has not ended: ${await stateOf(system, last)}`);
    const said = byForm(visible(await lastWords(system, last)));
    // The answer leaves this program, so nothing of the store of secrets may be in it, whatever wrote it there.
    const { text } = await system.call("trust.redact", { text: said });
    const bytes = Buffer.from(text);
    const isCut = bytes.length > MOST_ANSWER_BYTES;
    const { git_branch, worktree_path } = await system.call("ledger.session_get", {
      session_id: last.session_id,
    });
    // A copy in which nothing was changed is gone, and its branch with it.
    const isCopy =
      git_branch?.startsWith(`${BRAND.command}/`) === true &&
      (worktree_path == null || existsSync(worktree_path));
    const { usage } = receipt;
    return answers({
      task_id: values.task_id,
      state: receipt.terminal_state,
      answer: isCut
        ? wholePiece(bytes.subarray(0, MOST_ANSWER_BYTES), MOST_ANSWER_BYTES, false).text
        : text,
      is_cut: isCut,
      receipt: {
        reason: receipt.state_reason ?? null,
        checks: receipt.checks.map(({ check_id, outcome }) => ({ name: check_id, outcome })),
        ...(isCopy ? { branch: git_branch } : {}),
        started_utc: receipt.started_utc,
        finished_utc: receipt.finished_utc,
        input_tokens: sumOf(usage.input_uncached_tokens, usage.input_cached_tokens),
        output_tokens: usage.output_tokens,
        cost_usd: usage.cost_usd ?? null,
      },
    });
  }
}

export async function mustServe(system: KernelClient): Promise<void> {
  if (isOn(MCP_SERVE_FLAG.flag_id, EVERY_MODEL, await storedFlags(system))) return;
  throw new NotAvailable(
    `other agents may give no tasks here. To switch it on: ${BRAND.command} flags set ${MCP_SERVE_FLAG.flag_id} on`,
  );
}

const sumOf = (fresh: number | null, cached: number | null | undefined): number | null =>
  fresh === null ? null : fresh + (cached ?? 0);

/** The folder below the project, as `--scope` takes it. Empty for the project itself. A link counts as the place to which it leads. */
function folderBelow(root: string, typed: unknown): string {
  if (typed === undefined) return "";
  let real: string;
  try {
    real = realpathSync(resolve(root, String(typed))).normalize("NFC");
    if (!statSync(real).isDirectory()) throw new Error("no folder");
  } catch {
    // The same words as for one that lies elsewhere, or a caller could look which folders there are.
    throw new Refusal(NO_FOLDER);
  }
  if (real !== root && !real.startsWith(root === sep ? sep : `${root}${sep}`))
    throw new Refusal(NO_FOLDER);
  return relative(root, real);
}
const NO_FOLDER = "there is no such folder in this project";

async function runOf(system: KernelClient, run_id: string): Promise<Run | null> {
  try {
    return await system.call("run.get", { run_id });
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
}

/** The run that stands for the task now: another model can have taken it over. */
async function lastOf(system: KernelClient, run_id: string): Promise<Run | null> {
  let at = await runOf(system, run_id);
  for (let next = at && (await takenOver(system, at)); next; ) {
    at = await system.call("run.get", { run_id: next });
    next = await takenOver(system, at);
  }
  return at;
}

/** `lost`: its program is gone, and the person can go on with it. */
async function stateOf(system: KernelClient, last: Run): Promise<string> {
  const { run_id, session_id, state } = last;
  if (hasEnded(last)) return state;
  if (WAITS.includes(state)) return "waits_for_person";
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  if (runs.find((one) => one.run_id === run_id)?.is_lost === true) return "lost";
  // An agent of the task can ask while the run that leads it works.
  const { questions } = await system.call("trust.approval_list", {});
  if (questions.length === 0) return "working";
  const first = await firstOf(system, last);
  for (const { approval } of questions) {
    const asks = approval.run_id === undefined ? null : await runOf(system, approval.run_id);
    if (asks !== null && (await firstOf(system, asks)).run_id === first.run_id)
      return "waits_for_person";
  }
  return "working";
}
