/**
 * What a person has changed by hand in the files of a part that is in use (plan §10.4). Whoever takes a change back sees both versions first:
 * the one that the harness has written, and the one that lies there now. Nothing is written here.
 */
import { constants } from "node:fs";
import { lstat, mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { versionFiles } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import type { FileChange } from "../tui/changes.ts";
import { readable } from "./lines.ts";

type System = Pick<KernelClient, "call">;

export interface PartEdits {
  readonly artifact_id: string;
  readonly drifted: boolean;
  /** The digest of the files as they lie there now. Whoever lets them go names exactly this one. Null: they were deleted. */
  readonly live_sha256: string | null;
  /** From the version of the harness to the one of the person. */
  readonly files: readonly FileChange[];
}

/** A part has a few small files of text. More than this is no part, and nobody reads it on a page. */
const MOST_FILES = 200;
const MOST_BYTES = 1 << 20;
const TRIES = 5;

export async function editsOf(
  system: System,
  appHome: string,
  artifact_id: string,
): Promise<PartEdits> {
  // The person can still be writing. The lines belong to the digest only when it is the same one before and after.
  for (let tried = 1; ; tried += 1) {
    const { promoted, live, drifted } = await system.call("store.check_drift", { artifact_id });
    if (!drifted || promoted === null)
      return { artifact_id, drifted, live_sha256: live, files: [] };
    const files = await compareLive(system, appHome, artifact_id, promoted);
    const after = await system.call("store.check_drift", { artifact_id });
    if (after.live === live && after.promoted === promoted)
      return { artifact_id, drifted, live_sha256: live, files };
    if (tried === TRIES) throw new Error("the files of this part change all the time");
  }
}

async function compareLive(
  system: System,
  appHome: string,
  artifact_id: string,
  sha256: string,
): Promise<FileChange[]> {
  const artifacts = join(appHome, "store", "artifacts");
  const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
  const [ours, theirs] = await Promise.all([
    versionFiles(artifacts, manifest),
    filesIn(join(artifacts, artifact_id, "live")),
  ]);
  // A part of the interface: whoever finds no edits does not load it.
  const { compared } = await import("../tui/changes.ts");
  const keep = await mkdtemp(join(tmpdir(), "he-"));
  try {
    const found: FileChange[] = [];
    for (const path of [...new Set([...ours.keys(), ...theirs.keys()])].sort()) {
      const [was, now] = [ours.get(path), theirs.get(path)];
      if (typeof now === "string") {
        const how = was === undefined ? "new" : "changed";
        found.push({ path, how, added: 0, removed: 0, lines: [], why: now });
      } else if (was === undefined || now === undefined || !was.equals(now)) {
        const old = was === undefined ? null : readable(path, was);
        const change = await compared(keep, path, old, readable(path, now));
        found.push(now === undefined ? { ...change, how: "deleted" } : change);
      }
    }
    return found;
  } finally {
    await rm(keep, { recursive: true, force: true });
  }
}

/** Every file below a folder with its bytes, or why they are not read. A link is not followed: it could lead to anything of the person. */
async function filesIn(folder: string): Promise<Map<string, Buffer | string>> {
  const found = new Map<string, Buffer | string>();
  const walk = async (dir: string, before: string): Promise<void> => {
    for (const name of (await namesIn(dir)).sort()) {
      // Half of a folder would be a lie: the files that nobody has reached would look like deleted ones.
      if (found.size >= MOST_FILES)
        throw new Error(
          `this part has more than ${MOST_FILES} files, so its edits are not compared`,
        );
      const [place, path] = [join(dir, name), before === "" ? name : `${before}/${name}`];
      const is = await lstat(place);
      if (is.isDirectory()) await walk(place, path);
      else if (!is.isFile()) found.set(path, "this is no file, and it is not followed");
      else if (is.size > MOST_BYTES) found.set(path, "too large to be shown");
      else found.set(path, await bytesOf(place));
    }
  };
  await walk(folder, "");
  return found;
}

async function bytesOf(place: string): Promise<Buffer> {
  const file = await open(place, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** A folder that somebody has deleted has no files. */
async function namesIn(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return [];
    throw error;
  }
}
