/**
 * The programs that work on runs of a test home on their own (`run --detach`, and each run that a page begins). They outlive whoever began
 * them, as they should. One that is still starting while a test closes its home finds no kernel and starts one again, in a folder that is
 * being removed. So whoever closes a home ends its runs first, and waits until nobody works there any more.
 */
import { spawnSync } from "node:child_process";
import { readlinkSync, realpathSync } from "node:fs";
import { KernelClient } from "@harness/protocol";
import { WORKER } from "../../src/work/detach.ts";

const WAIT_MS = 60_000;
const said = (program: string, words: readonly string[]): string =>
  spawnSync(program, words, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";

/** The working folder of each program that still lives. Its words do not say whose it is, and its environment is nobody's business. */
function foldersOf(pids: readonly number[]): Map<number, string> {
  if (process.platform === "linux") {
    const found = new Map<number, string>();
    for (const pid of pids) {
      try {
        found.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        // intentionally ignored: it has ended since it was listed
      }
    }
    return found;
  }
  const lines = said("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]).split("\n");
  const found = new Map<number, string>();
  let pid = 0;
  for (const line of lines) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("n")) found.set(pid, line.slice(1));
  }
  return found;
}

/** The workers whose project is below a folder. */
export function workersBelow(folder: string): number[] {
  const place = `${realpathSync(folder)}/`;
  const pids = said("ps", ["-Ao", "pid=,args="])
    .split("\n")
    .filter((line) => new RegExp(`bin\\.ts ${WORKER}( |$)`).test(line))
    .map((line) => Number.parseInt(line, 10));
  if (pids.length === 0) return [];
  return [...foldersOf(pids)].flatMap(([pid, cwd]) => (`${cwd}/`.startsWith(place) ? [pid] : []));
}

/** Cancels what still works in a home, and waits until its workers have ended. `folder` holds the projects of the home. */
export async function endWorkers(appHome: string, folder: string): Promise<void> {
  if (workersBelow(folder).length === 0) return;
  // intentionally ignored: without a kernel nobody can be asked, and then only the waiting is left
  await cancelOpen(appHome).catch(() => undefined);
  const until = Date.now() + WAIT_MS;
  for (let left = workersBelow(folder); left.length > 0; left = workersBelow(folder)) {
    if (Date.now() > until)
      throw new Error(`the workers ${left.join(", ")} of ${folder} did not end within a minute`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function cancelOpen(appHome: string): Promise<void> {
  const owner = await KernelClient.connect({ appHome, as: "owner" });
  try {
    const { runs } = await owner.call("run.list", { open: true, limit: 500 });
    for (const { run_id } of runs)
      await owner
        .call("run.cancel", { command_id: crypto.randomUUID(), run_id })
        // intentionally ignored: it has ended since it was listed
        .catch(() => undefined);
  } finally {
    owner.close();
  }
}
