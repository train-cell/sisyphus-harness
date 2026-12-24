/** A run whose program is killed while it waits for an answer. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Workshop } from "./workshop.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");
/** The kernel gives a run away five seconds after its worker is gone. */
const LOST_MS = 5_500;

/** The first call of the scene has to be one that asks. `whileItWorks` is told the run before its program is gone. */
export async function cutOff(
  shop: Workshop,
  goal: string,
  whileItWorks: (runId: string) => Promise<void> = async () => undefined,
  words: readonly string[] = [],
): Promise<string> {
  const { PATH = "", TMPDIR = "" } = process.env;
  const all = [PROGRAM, "run", goal, "--wait-minutes", "5", ...words];
  const child = spawn(process.execPath, all, {
    env: { PATH, TMPDIR, ...shop.env },
    cwd: shop.root,
    stdio: "ignore",
  });
  const gone = new Promise((done) => child.once("close", done));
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
