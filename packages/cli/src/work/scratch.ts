/**
 * The copies of project files that a run has while a command works (`withSnapshots`), and what its browser has on the disk. A run takes its own
 * away at its end. One whose program was killed cannot, and its copies are files of a person that nobody would look for, so the next run does it.
 */
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { clearLeftovers } from "@harness/browser";
import type { KernelClient } from "@harness/protocol";
import { hasEnded } from "../runs.ts";

/** In the app home. It has a folder for each run that works, with the ID of the run. */
export const SCRATCH = "scratch";

/** Only what is left of a run that has ended goes. One that somebody can go on with keeps its folder. */
export async function sweepScratch(
  kernel: Pick<KernelClient, "call">,
  appHome: string,
): Promise<void> {
  const names = await readdir(join(appHome, SCRATCH)).catch(() => []); // intentionally ignored: then nothing is left
  for (const run_id of names) {
    try {
      if (!hasEnded(await kernel.call("run.get", { run_id }))) continue;
      await clearLeftovers(join(appHome, SCRATCH, run_id));
      await rm(join(appHome, SCRATCH, run_id), { recursive: true });
    } catch {
      // intentionally ignored: no run has this name, or its folder is being taken away already. The next run looks again.
    }
  }
}
