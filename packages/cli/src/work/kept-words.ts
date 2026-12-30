/**
 * Where the words of the person in a job on offer may go (plan §11.4, H11). A job is made of what the person has typed, and beside it stands the
 * rule of the runs in which they have typed it (`python/harness_evolve/grow/job.py`): what one of them could not send away, nobody sends away
 * later. The engine looks at it when it chooses a critic, and this is the door through which the words would leave.
 */
import { join } from "node:path";
import { type AnyChange, isDamaged } from "@harness/bff/wire";
import { contractSchemas, type KernelClient } from "@harness/protocol";
import { versionFiles } from "@harness/runtime";
import { allChanges } from "../history/changes.ts";
import type { KnownModel } from "./provider.ts";

type System = Pick<KernelClient, "call">;

const JOB = "cron_blueprint";
const FILE = "blueprint.json";

/** Whether this model may read the change. A critic gets the old version beside the new one, so both of them have to allow it. */
export async function mayRead(
  system: System,
  appHome: string,
  candidate_id: string,
  { provider, isLocal }: Pick<KnownModel, "provider" | "isLocal">,
): Promise<boolean> {
  if (isLocal) return true;
  const { artifact_type } = await system.call("promotion.rollout", { candidate_id });
  if (artifact_type !== JOB) return true;
  const change = await named(system, candidate_id);
  if (change === null || isDamaged(change)) return false;
  const { artifact_id, candidate_sha256, baseline_sha256 } = change.candidate;
  for (const sha256 of [candidate_sha256, baseline_sha256]) {
    if (sha256 == null) continue;
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    const files = await versionFiles(join(appHome, "store", "artifacts"), manifest);
    if (!allowedIn(files.get(FILE)).includes(provider.id)) return false;
  }
  return true;
}

async function named(system: System, candidate_id: string): Promise<AnyChange | null> {
  for await (const one of allChanges(system))
    if (!isDamaged(one) && one.candidate.candidate_id === candidate_id) return one;
  return null;
}

/** The providers that may have its words. A rule that does not read allows nobody. */
function allowedIn(file: Buffer | undefined): readonly string[] {
  let said: unknown;
  try {
    said = JSON.parse(file?.toString("utf8") ?? "null");
  } catch {
    // intentionally ignored: nobody can say then where these words may go
    return [];
  }
  const rule = contractSchemas.PrivacyRule.safeParse(
    (said as { privacy?: unknown } | null)?.privacy,
  );
  return rule.success && !rule.data.local_only ? rule.data.allowed_providers : [];
}
