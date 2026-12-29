/** The separate program that does the work of a job (plan H9: detached workers with a clean environment). */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { Socket } from "node:net";
import type { ContractTypes } from "@harness/protocol";

/** What a worker is told, as one line of JSON on its standard input. */
export interface Work {
  readonly format: "cron_work/1";
  readonly contract: ContractTypes["TaskContract"];
  /** `NO_MODEL` for a command of the person, which asks none. */
  readonly model_profile: string;
  /** The folder to work in, or null when the job changes nothing. */
  readonly worktree: string | null;
  /** The project of the person. With a worktree the contract names that one as its folder. */
  readonly repo_root: string;
}

/** Why a worker has begun no run. The scheduler has the words for a person. */
export const WORKER_PROBLEMS = [
  "model",
  "key",
  "privacy",
  "owner_limit",
  "no_room",
  "project",
] as const;
export type WorkerProblem = (typeof WORKER_PROBLEMS)[number];

/** The exit code of a worker that was told that another one has its run. No command of a person ends with it. */
export const TAKEN_CODE = 75;

/** How the program ended. Whether the run succeeded is what the kernel says, never the worker. */
export interface WorkerEnd {
  readonly code: number | null;
  /** What the worker said for the person, when it said something. */
  readonly answer?: string;
  /** Why it has begun no run, when it could say so. */
  readonly problem?: WorkerProblem;
  /** So many questions of the run had no answer in their time, so it did less than it wanted. */
  readonly unanswered?: number;
}

export interface WorkerRun {
  readonly done: Promise<WorkerEnd>;
  /** Asks the program to end, and ends it when it does not. */
  stop(): void;
  /** Nobody here waits for it any more, so it does not keep this program alive. It goes on, and `done` may never come. */
  letGo(): void;
}

export interface Worker {
  start(work: Work): WorkerRun;
}

/** Everything else stays out: keys and tokens of the person's shell have no place in a job. */
const KEPT = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ"];

export function cleanEnvironment(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    KEPT.flatMap((name) => (from[name] === undefined ? [] : [[name, from[name]]])),
  );
}

const MAX_OUTPUT = 1024 * 1024;
/** So much of an answer goes into a message. */
export const MAX_ANSWER = 20_000;
const STOP_GRACE_MS = 10_000;

/** The beginning of a text. A cut may leave half of a picture sign, which is no text: the kernel reads no message with one. */
export const cutTo = (text: string, most: number): string => text.slice(0, most).toWellFormed();

export interface ProcessWorkerOptions {
  /** The program and its fixed arguments. */
  readonly command: readonly [string, ...string[]];
  /** More variables that the program needs, for example its app home. */
  readonly env?: Readonly<Record<string, string>>;
  readonly stopGraceMs?: number;
}

export class ProcessWorker implements Worker {
  readonly #options: ProcessWorkerOptions;

  constructor(options: ProcessWorkerOptions) {
    this.#options = options;
  }

  start(work: Work): WorkerRun {
    const { command, env, stopGraceMs = STOP_GRACE_MS } = this.#options;
    const [program, ...args] = command;
    // Its own process group, so that whatever it started ends with it.
    const cwd = work.worktree ?? work.contract.project.root;
    const child = spawn(program, args, {
      cwd,
      detached: true,
      env: { ...cleanEnvironment(process.env), ...env, HARNESS_ORIGIN: "cron_run" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const output: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT) output.push(chunk);
    });
    // A program that ends before it reads its work closes the pipe. Its exit says enough.
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${JSON.stringify(work)}\n`);
    const signal = (name: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, name);
      } catch {
        // intentionally ignored: nothing of the group is left
        return;
      }
    };
    let timer: NodeJS.Timeout | undefined;
    const done = new Promise<WorkerEnd>((resolve) => {
      child.once("error", () =>
        // A folder that was moved, or that lies on a disk that is not there now, is the same error as a program that is missing.
        resolve({ code: null, ...(existsSync(cwd) ? {} : { problem: "project" }) }),
      );
      // What the worker left behind goes with it. It could also hold the output open, so that no "close" would come.
      child.once("exit", () => signal("SIGKILL"));
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, ...(size <= MAX_OUTPUT ? saidIn(Buffer.concat(output)) : {}) });
      });
    });
    const stop = (): void => {
      if (timer !== undefined || child.exitCode !== null || child.signalCode !== null) return;
      signal("SIGTERM");
      timer = setTimeout(() => signal("SIGKILL"), stopGraceMs);
    };
    const letGo = (): void => {
      child.unref();
      // The pipe of a child is a socket of Node.js, which its type does not say.
      (child.stdout as Socket).unref();
    };
    return { done, stop, letGo };
  }
}

/** What the last line says, when it is a JSON object: the members `answer`, `problem` and `unanswered`. Any other member counts for nothing. */
function saidIn(output: Buffer): Omit<WorkerEnd, "code"> {
  const last = output.toString("utf8").trimEnd().split("\n").at(-1) ?? "";
  let said: { readonly [name: string]: unknown } | null;
  try {
    said = JSON.parse(last) as typeof said;
  } catch {
    // intentionally ignored: a last line that is no JSON is no answer, and the run says how it ended
    return {};
  }
  const { answer, problem, unanswered } = said ?? {};
  const known = WORKER_PROBLEMS.find((one) => one === problem);
  return {
    ...(typeof answer === "string" && answer !== "" ? { answer: cutTo(answer, MAX_ANSWER) } : {}),
    ...(known === undefined ? {} : { problem: known }),
    ...(Number.isSafeInteger(unanswered) && Number(unanswered) > 0
      ? { unanswered: Number(unanswered) }
      : {}),
  };
}
