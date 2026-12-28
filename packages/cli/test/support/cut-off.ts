/** A run whose program is killed while it waits for an answer. */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { bash, type Workshop } from "./workshop.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");
/** The kernel gives a run away five seconds after it has seen that its worker is gone. On a busy computer it sees that late, so it is asked. */
async function untilLost(shop: Workshop, runId: string): Promise<void> {
  for (const until = Date.now() + 60_000; ; ) {
    const { runs } = await shop.at.system.call("run.list", { open: true, limit: 500 });
    // One that has ended meanwhile has nobody to lose.
    if (runs.find((run) => run.run_id === runId)?.is_lost !== false) return;
    if (Date.now() > until) throw new Error("the kernel still takes the run for one that works");
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** A played model that thinks for as long as somebody waits for its answer. */
export const untilNobodyAsks = (_ms: number, asked: AbortSignal | undefined): Promise<void> =>
  new Promise((done) => asked?.addEventListener("abort", () => done(), { once: true }));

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
  let runId = "";
  try {
    await shop.questionCode();
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    runId = runs.find((run) => run.parent_run_id === null)?.run_id ?? "";
    await whileItWorks(runId);
  } finally {
    child.kill("SIGKILL");
    await gone;
  }
  await untilLost(shop, runId);
  return runId;
}

/**
 * A run whose program is killed while its model thinks: it asks nothing, and in the record it goes on for ever. `whileItWorks` is told the
 * run before. When this ends, the kernel knows that nobody works on it.
 */
export async function killedAtWork(
  shop: Workshop,
  goal: string,
  whileItWorks: (runId: string) => Promise<void> = async () => undefined,
  words: readonly string[] = [],
): Promise<string> {
  await shop.modelSays([says(text("Αυτό δεν θα φτάσει ποτέ.", 1))], { sleep: untilNobodyAsks });
  const { child, gone } = startRun(shop, goal, words);
  let runId = "";
  try {
    for (const until = Date.now() + 60_000; ; ) {
      const { runs } = await shop.at.system.call("run.list", { open: true, limit: 500 });
      const run = runs.find((one) => one.goal === goal && one.state === "running");
      if (run !== undefined) {
        runId = run.run_id;
        await whileItWorks(runId);
        break;
      }
      if (Date.now() > until) throw new Error("the run has not begun to work");
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    child.kill("SIGKILL");
    await gone;
  }
  await untilLost(shop, runId);
  return runId;
}

/**
 * A run whose program is killed while a command of it works. Another program takes it over, sees that nobody knows how the command has ended,
 * and is gone too. In the record it is `reconciling`, and nobody works on it.
 */
export async function killedInCommand(shop: Workshop, goal: string): Promise<string> {
  await shop.modelSays([bash("touch begun; sleep 120"), says(text("Έγινε."))]);
  const { child, gone } = startRun(shop, goal);
  let run_id = "";
  try {
    const code = await shop.questionCode();
    const { runs } = await shop.at.system.call("run.list", { open: true, limit: 500 });
    run_id = runs.find((one) => one.goal === goal)?.run_id ?? "";
    const yes = await shop.cli(["approve", code, "--yes"]);
    if (yes.exit !== 0) throw new Error(yes.screen);
    for (const until = Date.now() + 60_000; ; ) {
      const { effects } = await shop.at.system.call("run.review", { run_id });
      if (effects.some(({ state }) => state === "dispatched")) break;
      if (Date.now() > until) throw new Error("the command has not begun");
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    child.kill("SIGKILL");
    await gone;
  }
  await untilLost(shop, run_id);
  const { run } = await shop.at.system.call("run.take_over", { run_id });
  if (run.state !== "reconciling") throw new Error(`the run is ${run.state}`);
  await untilLost(shop, run_id);
  return run_id;
}
