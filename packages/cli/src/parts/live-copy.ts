/**
 * The live parts of one kind, written whole into folders under the home (plan §12, points 4 and 5).
 *
 * Each live part of the kind is copied into `<root>/<version>/<name>/`. The `version` is the digest of the bytes that are copied, so a part that
 * the owner has edited in the store's live folder is a version of its own, and the version that was approved stays as it was. The `name` is the
 * name that its reader takes it for: a hook's hook_id, a blueprint's artifact ID. A version is made whole in one step: its files are written into
 * a staging folder, which is renamed to the version. When another writer was first, its folder is compared with ours and ours is dropped. So
 * what is right is not written again, and writers at the same time end with the same folders.
 *
 * Each look sets the time of every version that is live, so what is no longer live is taken away a day after it was last seen live. A run keeps
 * the version it began with (D40). A run that the owner's budget lets run longer than a day (`--max-minutes` takes any number) may outlast its
 * folder; then its hook is blocked and refuses its calls, and it is not run from another folder. What the owner takes back by putting a part
 * away is taken back by its yes, not by this folder.
 *
 * Two parts with the same name are both left out, and so is a part whose name a folder of the program or of the owner already has. Nobody can
 * say which one is meant, so a yes that is given to the name never runs one of them, and the owner's hook keeps its place.
 *
 * A staging folder that is more than ten minutes old is the leftover of a program that was killed. A younger one may belong to another writer.
 * A file is written with the execute bit that its manifest gives (0700), and any other with 0600. A version folder that holds other bytes than
 * the store's is moved aside with one rename, and the store's version is put in its place: the store is the truth.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import type { Files } from "@harness/runtime";
import { filesBelow, liveFiles, liveParts } from "./in-use.ts";

type System = Pick<KernelClient, "call">;

const RETIRE_MS = 24 * 60 * 60 * 1000;
const STAGING_MS = 10 * 60 * 1000;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface LiveKind {
  /** The folder under the home, for example `hooks-live`. */
  readonly root: string;
  /** The kind of the store, for example `hook`. */
  readonly kind: string;
  /** The name of the folder that the reader takes this part for, or null when the part is not read as this kind. */
  readonly nameOf: (artifact_id: string, files: Files) => string | null;
  /** Folders of the program or of the owner, whose names are taken. */
  readonly takenIn: readonly string[];
}

interface Copy {
  readonly version: string;
  readonly name: string;
  readonly files: Files;
  readonly executable: ReadonlySet<string>;
}

/** Writes the live parts of one kind and returns the version folders, which the readers read. */
export async function copyLiveParts(
  system: System,
  appHome: string,
  kind: LiveKind,
): Promise<string[]> {
  const root = join(appHome, kind.root);
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Made first: a copy that is killed in the middle leaves it, and a later copy takes it away once it is old.
  const staging = join(root, `.staging-${randomUUID()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const copies = await readCopies(system, appHome, kind);
    const taken = new Set(await namesIn(kind.takenIn));
    const counted = new Map<string, number>();
    for (const copy of copies) counted.set(copy.name, (counted.get(copy.name) ?? 0) + 1);
    const versions: string[] = [];
    for (const copy of copies) {
      if (counted.get(copy.name) !== 1 || taken.has(copy.name)) continue;
      const folder = await writeVersion(root, staging, copy);
      if (folder !== null) versions.push(folder);
    }
    // This look sees these versions live: their time is now, so each one is kept a day after the look that sees it last.
    const seen = new Date();
    await Promise.all(versions.map((folder) => utimes(folder, seen, seen)));
    await retire(root, new Set(versions.map((folder) => basename(folder))), seen.getTime());
    return versions;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function readCopies(system: System, appHome: string, kind: LiveKind): Promise<Copy[]> {
  const copies: Copy[] = [];
  for (const [artifact_id, sha256] of await liveParts(system)) {
    const copy = await readCopy(system, appHome, artifact_id, sha256, kind);
    if (copy !== null) copies.push(copy);
  }
  return copies;
}

/** One live part as a copy. A part that cannot be read is not copied, so an approved hook of it is blocked and refuses. */
async function readCopy(
  system: System,
  appHome: string,
  artifact_id: string,
  sha256: string,
  kind: LiveKind,
): Promise<Copy | null> {
  try {
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    if (manifest.kind !== kind.kind) return null;
    const live = join(appHome, "store", "artifacts", artifact_id, "live");
    const { files } = await liveFiles(live, manifest);
    const name = kind.nameOf(artifact_id, files);
    if (name === null || !SAFE_NAME.test(name)) return null;
    const executable = new Set<string>(
      manifest.files.filter((file) => file.executable).map((file) => file.path),
    );
    return { version: versionOf(files, executable), name, files, executable };
  } catch {
    // intentionally ignored: a part that cannot be read is left out, so the readers of its kind do not find it
    return null;
  }
}

/** The digest of the bytes and the execute bits that are copied: an edited part has another one. */
function versionOf(files: Files, executable: ReadonlySet<string>): string {
  const entries = [...files]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, bytes]) => [
      path,
      createHash("sha256").update(bytes).digest("hex"),
      executable.has(path),
    ]);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/** The version folder with this copy in it, made now, or the one that another writer made first. Null when that one is not the same. */
async function writeVersion(root: string, staging: string, copy: Copy): Promise<string | null> {
  const target = join(root, copy.version);
  if (await isFolder(target)) {
    if (await sameFiles(join(target, copy.name), copy.files)) return target;
    // A folder with other bytes is damaged: it is moved aside into the staging folder, and the store's version is written in its place.
    await moveAside(target, join(staging, `damaged-${randomUUID()}`));
  }
  const made = join(staging, copy.version);
  for (const [path, bytes] of copy.files) {
    const place = join(made, copy.name, path);
    await mkdir(dirname(place), { recursive: true, mode: 0o700 });
    await writeFile(place, bytes, { mode: copy.executable.has(path) ? 0o700 : 0o600 });
  }
  try {
    await rename(made, target);
    return target;
  } catch (error) {
    if (!isTaken(error)) throw error;
    // Another writer was first: its folder is this version, or it is not, and then nobody reads this one.
    return (await sameFiles(join(target, copy.name), copy.files)) ? target : null;
  }
}

/** Moves a damaged version folder aside. Another writer may have moved it already, and then there is nothing to move. */
async function moveAside(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Takes away what nobody can still read: a version that is no longer live, a day after it was last seen live, and a staging folder of a killed copy. */
async function retire(root: string, keep: ReadonlySet<string>, now: number): Promise<void> {
  for (const name of await entriesIn(root)) {
    if (keep.has(name)) continue;
    const written = await stat(join(root, name)).then(
      ({ mtimeMs }) => mtimeMs,
      () => null,
    );
    if (written === null) continue;
    const isLeftover = name.startsWith(".staging-")
      ? now - written > STAGING_MS
      : now - written > RETIRE_MS;
    if (isLeftover) await rm(join(root, name), { recursive: true, force: true });
  }
}

async function sameFiles(folder: string, files: Files): Promise<boolean> {
  // intentionally ignored: a folder that cannot be read is not the same as ours, so this version is not written over it.
  const below = await filesBelow(folder).catch(() => null);
  if (below === null || below.size !== files.size) return false;
  for (const [path, bytes] of files) if (!below.get(path)?.equals(bytes)) return false;
  return true;
}

/** The names of the folders that are in these folders: the hooks of a folder of hooks, for example. */
export async function namesIn(folders: readonly string[]): Promise<string[]> {
  const names: string[] = [];
  for (const folder of folders) {
    const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) if (!entry.isFile()) names.push(entry.name);
  }
  return names;
}

async function entriesIn(folder: string): Promise<string[]> {
  return readdir(folder).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

const isTaken = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOTEMPTY" || code === "EEXIST";
};
