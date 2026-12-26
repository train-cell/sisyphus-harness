/** A program of the evaluation, in the Python environment of this checkout. What it prints on stdout is its answer. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotAvailable } from "../errors.ts";
import type { Io } from "../io.ts";

export const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");

/** So long a program that was told to end may take for it: it stops the arm that it has started, and closes its attempt. */
const GRACE_MS = 60_000;

export interface Asked {
  readonly args: readonly string[];
  readonly io: Io;
  /** The program knows `--stop-when-stdin-closes`, and it ends with this one, also when nobody could tell it: after a SIGKILL. */
  readonly isTied?: boolean;
  /** What the program finds in its environment. Without it, everything that this program has. */
  readonly env?: NodeJS.ProcessEnv;
  /** So long it may take to end after it was told to. Then it is killed. */
  readonly graceMs?: number;
  /** Each line that the program says about its work, while it works. */
  readonly onLine?: (line: string) => void;
}

export interface Answered {
  /** Null when a signal has ended it. */
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** Runs it to its end. After Ctrl-C it is told once, and it gets the time that it needs to end what it has started. */
export async function askPython({
  args,
  io,
  isTied = false,
  env = process.env,
  graceMs = GRACE_MS,
  onLine,
}: Asked): Promise<Answered> {
  const python = resolve(ROOT, ".venv/bin/python");
  if (!existsSync(python)) {
    throw new NotAvailable("Python is not set up for trials. In a checkout: scripts/setup.sh");
  }
  const words = isTied ? [...args, "--stop-when-stdin-closes"] : args;
  const program = spawn(python, words, { cwd: ROOT, stdio: "pipe", env });
  // Nothing is written into it. The system closes it when this program ends, however that is.
  if (!isTied) program.stdin.end();
  let killed: NodeJS.Timeout | undefined;
  const stop = () => {
    program.kill("SIGTERM");
    // One that does not listen would keep whoever waits for it, for good.
    killed = setTimeout(() => program.kill("SIGKILL"), graceMs);
  };
  if (io.interrupted.aborted) stop();
  io.interrupted.addEventListener("abort", stop, { once: true });
  let [out, err, told] = ["", "", 0];
  program.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  program.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
    for (let end = err.indexOf("\n", told); end >= 0; end = err.indexOf("\n", told)) {
      onLine?.(err.slice(told, end));
      told = end + 1;
    }
  });
  const code = await new Promise<number | null>((done, fail) => {
    program.once("error", fail);
    program.once("close", done);
  }).finally(() => {
    clearTimeout(killed);
    io.interrupted.removeEventListener("abort", stop);
  });
  return { code, out, err };
}

/** `name: ERR_…: words`: the code is for a program, and the words are for a person. The last one says why it ended. */
export function refusalIn(name: string, err: string): { code: string; words: string } | null {
  const found = err.split("\n").findLast((line) => line.startsWith(`${name}: ERR_`));
  const [, code, words] = /: (ERR_[A-Z_]+): (.+)$/.exec(found ?? "") ?? [];
  return code === undefined || words === undefined ? null : { code, words };
}
