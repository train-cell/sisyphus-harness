/**
 * The hooks that the store has live (plan §12, point 4). Each live part of kind `hook` is one folder of hooks, in a version folder under
 * `hooks-live` in the home (see live-copy.ts). Nothing runs from it until the owner has approved exactly its digest (`hooks approve`).
 */
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { liveFiles, liveParts } from "./in-use.ts";
import { copyLiveParts, namesIn } from "./live-copy.ts";

export const LIVE_HOOKS = "hooks-live";

type System = Pick<KernelClient, "call">;

/**
 * Writes the live hooks and returns the version folders, each a folder of hooks. `owned` are the folders of the program and of the owner:
 * a live hook with the ID of one of their hooks is left out, so that theirs keeps its place and its yes.
 */
export function writeLiveHooks(
  system: System,
  appHome: string,
  owned: readonly string[],
): Promise<string[]> {
  return copyLiveParts(system, appHome, {
    root: LIVE_HOOKS,
    kind: "hook",
    nameOf: (_artifact_id, files) => hookIdOf(files),
    takenIn: owned,
  });
}

/** The hook_id in the manifest of a hook, or null when it has none that reads. */
export function hookIdOf(files: ReadonlyMap<string, Buffer>): string | null {
  const bytes = files.get("hook.json");
  if (bytes === undefined) return null;
  try {
    const { hook_id } = JSON.parse(bytes.toString("utf8")) as { hook_id?: unknown };
    return typeof hook_id === "string" ? hook_id : null;
  } catch {
    // intentionally ignored: a hook.json that does not read has no ID, and the part is not a hook of the set
    return null;
  }
}

/**
 * What a live hook's yes is, read before its part goes: the hook_id that the yes is given for; "unreadable" when the part is a hook whose files
 * do not read, so that its hook_id is not known; null when the part is not a hook, or when its hook_id is one of the program's or the owner's,
 * whose yes is not the part's to take back.
 */
export type YesOfLive = { readonly hook_id: string } | "unreadable" | null;

export async function yesOfLive(
  system: System,
  appHome: string,
  artifact_id: string,
  owned: readonly string[],
): Promise<YesOfLive> {
  const sha256 = (await liveParts(system)).get(artifact_id);
  if (sha256 === undefined) return null;
  const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
  if (manifest.kind !== "hook") return null;
  // A part whose files do not read is still put away; its yes is the one that cannot be read, and the person is told so.
  const read = await liveFiles(
    join(appHome, "store", "artifacts", artifact_id, "live"),
    manifest,
  ).then(
    ({ files }) => files,
    () => null,
  );
  const hookId = read === null ? null : hookIdOf(read);
  if (hookId === null) return "unreadable";
  return (await namesIn(owned)).includes(hookId) ? null : { hook_id: hookId };
}
