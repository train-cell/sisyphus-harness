/**
 * Starts `daemon serve` as a program of its own in the background, with the environment it was given and a log of its own. The program is
 * not tied to the terminal that started it: it lives until a stop or a kill, and it holds its lease in the kernel.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The command-line program of this package, the same one that the person starts. */
export const PROGRAM = fileURLToPath(new URL("../bin.ts", import.meta.url));

export function spawnServe(
  appHome: string,
  env: NodeJS.ProcessEnv,
  extra: readonly string[] = [],
): ChildProcess {
  const folder = join(appHome, "daemon");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const log = openSync(join(folder, "log.txt"), "a", 0o600);
  const child = spawn(process.execPath, [PROGRAM, "daemon", "serve", ...extra], {
    detached: true,
    stdio: ["ignore", log, log],
    env,
    cwd: appHome,
  });
  child.unref();
  return child;
}
