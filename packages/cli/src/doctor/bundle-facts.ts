/** What the support bundle reads from this computer: the checks of `doctor`, the settings, the runs and the machine (plan §15, R23). */

import { arch, cpus, homedir, platform, release, totalmem } from "node:os";
import { readModels } from "../models/settings.ts";
import { VERSION } from "../version.ts";
import type { Facts } from "./bundle.ts";
import type { Around } from "./checks.ts";
import { findingsOf } from "./checks.ts";
import { personalOf } from "./clean.ts";

const GB = 1024 ** 3;
/** The newest runs that the kernel lists for the bundle; only the failed ones of them are kept. */
const LISTED = 500;

export async function factsOf(around: Omit<Around, "isReport">): Promise<Facts> {
  const { env, kernel } = around;
  const home = env.HOME ?? homedir();
  const models = await readModels(kernel.appHome);
  const checks = await findingsOf({ ...around, isReport: true });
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
    personal: personalOf(home).names,
  };
}
