/** The separate program that does the work of a job (plan H9: detached workers with a clean environment). */
import { spawn } from "node:child_process";
import type { ContractTypes } from "@harness/protocol";

/** What a worker is told, as one line of JSON on its standard input. */
export interface Work {
  readonly format: "cron_work/1";
  readonly contract: ContractTypes["TaskContract"];
  readonly model_profile: string;
  /** The folder to work in, or null when the job changes nothing. */
  readonly worktree: string | null;
}

/** How the program ended. Whether the run succeeded is what the kernel says, never the worker. */
export interface WorkerEnd {
  readonly code: number | null;
  /** What the worker said for the person, when it said something. */
  readonly answer?: string;
}

export interface WorkerRun {
  readonly done: Promise<WorkerEnd>;
  /** Asks the program to end, and ends it when it does not. */
  stop(): void;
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
const MAX_ANSWER = 20_000;
const STOP_GRACE_MS = 10_000;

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
    const child = spawn(program, args, {
      cwd: work.worktree ?? work.contract.project.root,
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
      child.once("error", () => resolve({ code: null }));
      // What the worker left behind goes with it. It could also hold the output open, so that no "close" would come.
      child.once("exit", () => signal("SIGKILL"));
      child.once("close", (code) => {
        clearTimeout(timer);
        const answer = size <= MAX_OUTPUT ? answerIn(Buffer.concat(output)) : undefined;
        resolve(answer === undefined ? { code } : { code, answer });
      });
    });
    const stop = (): void => {
      if (timer !== undefined || child.exitCode !== null || child.signalCode !== null) return;
      signal("SIGTERM");
      timer = setTimeout(() => signal("SIGKILL"), stopGraceMs);
    };
    return { done, stop };
  }
}

/** The text for the person: the member `answer` of the last line, when that line is a JSON object. */
function answerIn(output: Buffer): string | undefined {
  const last = output.toString("utf8").trimEnd().split("\n").at(-1) ?? "";
  try {
    const said = (JSON.parse(last) as { answer?: unknown } | null)?.answer;
    return typeof said === "string" && said !== "" ? said.slice(0, MAX_ANSWER) : undefined;
  } catch {
    // intentionally ignored: a last line that is no JSON is no answer, and the run says how it ended
    return undefined;
  }
}
