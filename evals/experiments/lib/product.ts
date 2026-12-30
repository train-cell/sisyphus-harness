/** The program itself, as a person starts it: its own command, the words of the task on its standard input, and its answer as JSON. */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseStrict } from "../../../packages/protocol/src/index.ts";
import { ExperimentError } from "./errors.ts";
import { HERE } from "./settings.ts";

const PROGRAM = "packages/cli/src/bin.ts";
/** After Ctrl-C the program ends its helpers first. */
const END_MS = 20_000;

export interface Said extends Output {
  readonly result: ProductResult | null;
}

export interface Output {
  readonly exit: number | null;
  readonly ms: number;
  readonly out: string;
  /** What it said to the person. */
  readonly notes: string;
}

export interface Asked {
  readonly goal: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** The checkout whose program it is. Without it that is this one. */
  readonly checkout?: string;
}

/** What the arm needs of the answer of `run --json`. */
export interface ProductResult {
  readonly run_id: string;
  readonly answer: string | null;
  readonly [name: string]: unknown;
}

/** The command `run`, with what its answer says. */
export async function runProduct(words: readonly string[], asked: Asked): Promise<Said> {
  const said = await runCommand(words, asked);
  return { ...said, result: resultIn(said.out) };
}

/** Any command. `goal` is what stands on its standard input. */
export async function runCommand(
  words: readonly string[],
  { goal, env, cwd, signal, checkout = resolve(HERE, "../..") }: Asked,
): Promise<Output> {
  const began = performance.now();
  const file = resolve(checkout, PROGRAM);
  // The home of an attempt is gone after it, so nobody keeps the compiled code of the program there, and nothing works on beside the next attempt.
  const inHome = { ...env, NODE_DISABLE_COMPILE_CACHE: "1" };
  const program = spawn(process.execPath, [file, ...words], { cwd, env: inHome, stdio: "pipe" });
  let [out, notes] = ["", ""];
  program.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  program.stderr.setEncoding("utf8").on("data", (piece: string) => {
    notes += piece;
  });
  // intentionally ignored: a program that ends before it has read its task says why on its own
  program.stdin.on("error", () => undefined);
  program.stdin.end(goal);
  const ended = new Promise<number | null>((done, fail) => {
    program.once("error", fail);
    program.once("close", done);
  });
  const stop = () => {
    program.kill("SIGTERM");
    sleep(END_MS, undefined, { ref: false }).then(() => program.kill("SIGKILL"));
  };
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  const exit = await ended.finally(() => signal.removeEventListener("abort", stop));
  const ms = Math.round(performance.now() - began);
  if (signal.aborted) throw new ExperimentError("ERR_INTERRUPTED", "the attempt was stopped");
  return { exit, ms, out, notes };
}

function resultIn(out: string): ProductResult | null {
  if (out.trim() === "") return null;
  const value = parseStrict(out) as unknown as ProductResult;
  return typeof value?.run_id === "string" ? value : null;
}
