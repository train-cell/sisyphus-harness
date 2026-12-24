/** Gives a run to a program of its own, which goes on when this terminal is closed. The token goes through a pipe, so no list of programs shows it. */
import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import type { Job } from "./begin.ts";

const PROGRAM = fileURLToPath(new URL("../bin.ts", import.meta.url));
export const WORKER = "work-on";

export async function giveAway(
  job: Job,
  appHome: string,
  env: NodeJS.ProcessEnv,
): Promise<{ pid: number; log: string }> {
  const log = join(appHome, "logs", `${job.grant.run.run_id}.log`);
  const file = await open(log, "a", 0o600);
  try {
    const child = spawn(process.execPath, [PROGRAM, WORKER, "--plain"], {
      cwd: job.grant.run.contract.project.root,
      env: { ...env, APP_HOME: appHome },
      detached: true,
      stdio: ["pipe", file.fd, file.fd],
    });
    const started = new Promise<void>((done, fail) => {
      child.once("spawn", done);
      child.once("error", fail);
    });
    await started;
    await pipeline([JSON.stringify(job)], child.stdin as Writable);
    child.unref();
    return { pid: child.pid ?? 0, log };
  } finally {
    await file.close();
  }
}
