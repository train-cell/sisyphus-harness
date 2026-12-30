/**
 * The cron blueprints that the store has live (plan §12, point 5). Each live part of kind `cron_blueprint` is copied into a version folder
 * under `blueprints-live` in the home (see live-copy.ts). A blueprint only offers a job: the cron service lists it, and the owner registers it.
 */
import type { KernelClient } from "@harness/protocol";
import { liveParts } from "./in-use.ts";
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

/**
 * Whether this harness has made the live version of a part itself, from nothing. The program writes the origin of a version into the store, and no file
 * of a plugin says it. A change of the harness to a part has a version before it, and that one can be of a stranger.
 */
export async function isOwnPart(
  system: Pick<KernelClient, "call">,
  artifact_id: string,
): Promise<boolean> {
  const sha256 = (await liveParts(system)).get(artifact_id);
  if (sha256 === undefined) return false;
  const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
  return manifest.origin.kind === "harness" && manifest.previous_sha256 === undefined;
}
