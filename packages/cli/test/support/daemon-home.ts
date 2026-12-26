/**
 * The end of a test of the lasting program. A program that the test started may still write into its home for a moment after its lease is
 * gone, so the home is removed only once the program has exited. Only the home of this test is removed: the homes of other test files run
 * at the same time (plan part H, point 2).
 */
import { rmSync } from "node:fs";
import { readState } from "../../src/daemon/state.ts";

/** Waits until the program that the home last recorded has exited. Signal 0 only asks whether it is there. */
export async function programEnded(appHome: string, withinMs = 20_000): Promise<void> {
  const pid = readState(appHome)?.pid;
  if (pid === undefined) return;
  for (const deadline = Date.now() + withinMs; ; ) {
    try {
      process.kill(pid, 0);
    } catch {
      // intentionally ignored: signal 0 throws once the program has exited, which is what this waits for.
      return;
    }
    if (Date.now() > deadline) throw new Error(`the program ${pid} of this test is still there`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

export function removeOwnHome(appHome: string): void {
  rmSync(appHome, { recursive: true, force: true });
}
