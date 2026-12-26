/** What the support bundle reads from this computer: the checks of `doctor`, the settings, the runs and the machine (plan §15, R23). */

import { arch, cpus, homedir, hostname, platform, release, totalmem, userInfo } from "node:os";
import { basename } from "node:path";
import { readModels } from "../models/settings.ts";
import { VERSION } from "../version.ts";
import type { Facts } from "./bundle.ts";
import type { Around } from "./checks.ts";
import { findingsOf } from "./checks.ts";

const GB = 1024 ** 3;
/** The newest runs that the kernel lists for the bundle; only the failed ones of them are kept. */
const LISTED = 500;

/** The names of the person and of the computer. The bundle never has them, and a text that has one gets it taken out. */
function personalNames(home: string | undefined): string[] {
  const names: string[] = [hostname()];
  try {
    names.push(userInfo().username);
  } catch {
    // intentionally ignored: a computer without a user name has only the host name to hide
  }
  if (home !== undefined) names.push(basename(home));
  return names;
}

export async function factsOf(around: Around): Promise<Facts> {
  const { env, kernel } = around;
  const home = env.HOME ?? homedir();
  const models = await readModels(kernel.appHome);
  const checks = await findingsOf(around);
  const client = await kernel.owner();
  const { runs } = await client.call("run.list", { limit: LISTED });
  return {
    version: VERSION,
    node: process.version,
    platform: platform(),
    arch: arch(),
    release: release(),
    cpus: cpus().length,
    memoryGb: Math.round(totalmem() / GB),
    home,
    appHome: kernel.appHome,
    checks,
    models,
    runs: runs.map((run) => ({
      state: run.state,
      state_reason: run.state_reason,
      created_at: run.created_at,
      updated_at: run.updated_at,
      goal: run.goal,
    })),
    personal: personalNames(home),
  };
}
