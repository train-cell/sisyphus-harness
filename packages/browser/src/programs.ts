/**
 * The programs of one browser. Playwright starts Chromium as the first of a group of its own, and does not say its number. It is found by the
 * folder of its profile, which nobody else has: its name has a random part and stands in the arguments.
 */
import { execFile } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

const LOOK_MS = 50;
const AFTER_KILL_MS = 3_000;

/** The group of the browser with this profile, or null when none runs. */
async function groupOf(profile: string): Promise<number | null> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-axww", "-o", "pid=,pgid=,command="], {
    maxBuffer: 64 << 20,
  });
  for (const line of stdout.split("\n")) {
    const [, pid, group] = /^\s*(\d+)\s+(\d+)\s/.exec(line) ?? [];
    // Only the first one of a group stands for it: any other program with these words in its arguments is somebody who looks.
    if (pid === group && line.includes(`--user-data-dir=${profile} `)) return Number(group);
  }
  return null;
}

/** Ends what is left of the browser with this profile. When nobody is left, it does nothing. */
export async function endPrograms(profile: string): Promise<void> {
  const until = performance.now() + AFTER_KILL_MS;
  for (;;) {
    const group = await groupOf(profile);
    if (group === null) return;
    if (performance.now() > until)
      throw new Error("the browser has not ended, although it was killed");
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // intentionally ignored: it has ended meanwhile, and the next look says so
    }
    await pause(LOOK_MS);
  }
}
