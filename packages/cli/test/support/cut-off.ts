/** A run whose program is killed while it waits for an answer. */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import type { Workshop } from "./workshop.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");
/** The kernel gives a run away five seconds after its worker is gone. */
const LOST_MS = 5_500;

/** A run in a program of its own, which waits long enough for an answer. */
export function startRun(shop: Workshop, goal: string, words: readonly string[] = []): Started {
  return startProgram(shop, ["run", goal, "--wait-minutes", "5", ...words]);
}

/** The real program as a process of its own, without a terminal. `gone` has its exit code, or null when a signal has ended it. */
export interface Started {
  readonly child: ChildProcess;
  readonly gone: Promise<number | null>;
}

export function startProgram(shop: Workshop, words: readonly string[]): Started {
  const { PATH = "", TMPDIR = "" } = process.env;
  const child = spawn(process.execPath, [PROGRAM, ...words], {
    env: { PATH, TMPDIR, ...shop.env },
    cwd: shop.root,
    stdio: "ignore",
  });
  return { child, gone: new Promise((done) => child.once("close", done)) };
}

/** The first call of the scene has to be one that asks. `whileItWorks` is told the run before its program is gone. */
export async function cutOff(
  shop: Workshop,
  goal: string,
  whileItWorks: (runId: string) => Promise<void> = async () => undefined,
  words: readonly string[] = [],
): Promise<string> {
  const { child, gone } = startRun(shop, goal, words);
  try {
    await shop.questionCode();
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    const runId = runs.find((run) => run.parent_run_id === null)?.run_id ?? "";
    await whileItWorks(runId);
    return runId;
  } finally {
    child.kill("SIGKILL");
    await gone;
    await new Promise((done) => setTimeout(done, LOST_MS));
  }
}
