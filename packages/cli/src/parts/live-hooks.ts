/**
 * The hooks that the store has live (plan §12, point 4). A live part of kind `hook` is written, whole, into a folder named by its ID under
 * `hooks-live` in the home, which is one more folder of hooks. It is written again every time that hooks are looked at, so what the folder
 * holds is what is live now: an undo or a rollback changes its files (and the owner's yes no longer fits them), and an archive takes it away.
 * Nothing runs from it until the owner has approved exactly its digest (`hooks approve`).
 *
 * A part that cannot be read is left out of the folder. An approved hook whose folder is gone is blocked, so a damaged hook refuses; no
 * other part is affected, and a run never stops because of one.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { liveFiles, liveParts } from "./in-use.ts";

export const LIVE_HOOKS = "hooks-live";

type System = Pick<KernelClient, "call">;

/** Writes the live hooks into their folder and returns that folder. Files that are no longer live are removed. */
export async function writeLiveHooks(system: System, appHome: string): Promise<string> {
  const root = join(appHome, LIVE_HOOKS);
  // Staged beside the folder, not in it: a folder inside the root would be read as a hook.
  const staging = join(appHome, `${LIVE_HOOKS}.staging-${randomUUID()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const wanted = new Set<string>();
    for (const [id, sha256] of await liveParts(system)) {
      const copied = await copyIfHook(system, appHome, staging, id, sha256);
      if (copied) wanted.add(id);
    }
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const name of await namesIn(root)) {
      if (!wanted.has(name)) await rm(join(root, name), { recursive: true, force: true });
    }
    for (const id of wanted) {
      await rm(join(root, id), { recursive: true, force: true });
      await rename(join(staging, id), join(root, id));
    }
    return root;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Copies one live part into the staging folder, when it is a hook. Any part that cannot be read is not a hook here. */
async function copyIfHook(
  system: System,
  appHome: string,
  staging: string,
  artifact_id: string,
  sha256: string,
): Promise<boolean> {
  try {
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    if (manifest.kind !== "hook") return false;
    const live = join(appHome, "store", "artifacts", artifact_id, "live");
    const { files } = await liveFiles(live, manifest);
    for (const [path, bytes] of files) {
      const place = join(staging, artifact_id, path);
      await mkdir(dirname(place), { recursive: true, mode: 0o700 });
      await writeFile(place, bytes, { mode: 0o600 });
    }
    return true;
  } catch {
    // intentionally ignored: a part that cannot be read is left out, so an approved hook of it is blocked
    return false;
  }
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).filter((name) => !name.startsWith("."));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
