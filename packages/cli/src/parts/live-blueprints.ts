/**
 * The cron blueprints that the store has live (plan §12, point 5). Each live part of kind `cron_blueprint` is copied into a version folder
 * under `blueprints-live` in the home (see live-copy.ts). A blueprint only offers a job: the cron service lists it, and the owner registers it.
 */
import type { KernelClient } from "@harness/protocol";
import { copyLiveParts } from "./live-copy.ts";

export const LIVE_BLUEPRINTS = "blueprints-live";

/** Writes the live blueprints and returns the version folders: each holds one folder per blueprint, named by its part. */
export function writeLiveBlueprints(
  system: Pick<KernelClient, "call">,
  appHome: string,
): Promise<string[]> {
  return copyLiveParts(system, appHome, {
    root: LIVE_BLUEPRINTS,
    kind: "cron_blueprint",
    nameOf: (artifact_id) => artifact_id,
    takenIn: [],
  });
}
