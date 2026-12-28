/**
 * The state of one file of a project, and the two ways to bring it back: put a state in its place, or take the file away. Both do
 * so only when the file still is what the caller believes it is. Paths are relative to the project, with `/`.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants as fs } from "node:fs";
import {
  link,
  lstat,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rmdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { RuntimeError } from "../errors.ts";
import { type HeldFolder, heldFolders } from "./held-folder.ts";

/** The content of a longer file is not kept. Its digest is known, so a change of it is still seen. */
export const MAX_KEPT_BYTES = 16 << 20;
/** The digest of a file that this user may not read. No content has it. */
const UNREADABLE = "0".repeat(64);

export interface FileState {
  /** The content of a link is the path that it leads to. Links are never followed. */
  readonly kind: "file" | "link";
  readonly sha256: string;
  readonly mode: number;
  readonly bytes: number;
  /** The handles of the content, when it was kept. */
  readonly content?: readonly string[];
}

/** Null: there is no file. A folder under this name counts as none. */
export type MaybeFile = FileState | null;

export interface Seen {
  readonly state: FileState;
  /** Null when the content is too long to keep, or may not be read. */
  readonly content: Buffer | null;
}

export function isSame(one: MaybeFile, other: MaybeFile): boolean {
  if (one === null || other === null) return one === other;
  const sameMode = one.kind === "link" || one.mode === other.mode;
  return one.kind === other.kind && one.sha256 === other.sha256 && sameMode;
}

export const sha256Of = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** Where the file is. What git keeps for itself is no file of the project, and no path leads out of the project. */
export function placeIn(root: string, path: string): string {
  const parts = path.split("/");
  const isPlain = parts.every((part) => !["", ".", ".."].includes(part) && !part.includes("\0"));
  if (!isPlain || parts.some((part) => part.toLowerCase() === ".git")) {
    throw new RuntimeError("ERR_PATH_INVALID", "this is no path of a file in the project");
  }
  return join(root, ...parts);
}

const { holdInside } = heldFolders(() => changed());

/**
 * Does something with a file through the folder that holds it, which stays open meanwhile. A command can still run and exchange a folder on
 * the way for a link at any moment, and through the name of the file all of this would happen in another place.
 */
export async function inPlace<T>(
  root: string,
  path: string,
  work: (file: string, folder: HeldFolder) => Promise<T>,
  make = false,
): Promise<T> {
  // A link above the project is of the person, and no command of a run reaches it.
  const absolute = placeIn(await realpath(root), path);
  const folder = await holdInside({ absolute, relative: path }, "above", make);
  try {
    return await work(folder.pathOf(basename(absolute)), folder);
  } catch (error) {
    // The folder was a link at this moment, and no link is followed.
    throw systemCode(error) === "ELOOP" ? changed() : error;
  } finally {
    await folder.close();
  }
}

/** Null also when something on the way is no folder: what is behind a link in the place of a folder is another file. */
export async function look(root: string, path: string): Promise<Seen | null> {
  placeIn(root, path);
  if ((await crooked(root, path)) !== null) return null;
  return await inPlace(root, path, lookAt).catch((error: unknown) => {
    // Gone, or a link in the place of a folder at this very moment.
    if (["ENOENT", CHANGED].includes(systemCode(error))) return null;
    throw error;
  });
}

/** `absolute` is a name in a folder that is held open. */
async function lookAt(absolute: string): Promise<Seen | null> {
  const found = await lstatOrNull(absolute);
  if (found === null) return null;
  const mode = found.mode & 0o7777;
  if (found.isSymbolicLink()) {
    const target = await readlink(absolute).catch((error: unknown) => {
      // It is no link any more.
      throw systemCode(error) === "EINVAL" ? changed() : error;
    });
    const content = Buffer.from(target, "utf8");
    return {
      state: { kind: "link", sha256: sha256Of(content), mode, bytes: content.length },
      content,
    };
  }
  if (!found.isFile()) return null;
  const state = { kind: "file", mode, bytes: found.size } as const;
  try {
    if (found.size > MAX_KEPT_BYTES) {
      return { state: { ...state, sha256: await digestOfLong(absolute) }, content: null };
    }
    const content = await readFile(absolute, { flag: fs.O_RDONLY | fs.O_NOFOLLOW });
    return { state: { ...state, sha256: sha256Of(content), bytes: content.length }, content };
  } catch (error) {
    const code = systemCode(error);
    if (code === "ENOENT") return null;
    if (code === "EACCES" || code === "EPERM") {
      return { state: { ...state, sha256: UNREADABLE }, content: null };
    }
    throw error;
  }
}

async function digestOfLong(absolute: string): Promise<string> {
  const hash = createHash("sha256");
  const file = await open(absolute, fs.O_RDONLY | fs.O_NOFOLLOW);
  // The stream closes the file.
  for await (const part of file.createReadStream()) hash.update(part as Buffer);
  return hash.digest("hex");
}

/** The name under which a change writes a file before the file gets its own. It says nothing, and the record of the change is enough to find it. */
const partOf = (change: string, path: string): string =>
  `.${sha256Of(Buffer.from(`${change}\0${path}`)).slice(0, 16)}.part`;

/** Takes away what a change that was killed has written beside a file and never given its name. */
export async function dropPart(root: string, path: string, change: string): Promise<void> {
  placeIn(root, path);
  // What is behind a link in the place of a folder is not of this change.
  if ((await crooked(root, path)) !== null) return;
  await inPlace(root, path, (_file, folder) => unlink(folder.pathOf(partOf(change, path)))).catch(
    (error: unknown) => {
      if (!["ENOENT", "ENOTDIR"].includes(systemCode(error))) throw error;
    },
  );
}

/** Puts `next` in the place of `now`, in one step: whoever reads sees the old state or the new one. `change` is an ID that comes once. */
export async function putBack(
  root: string,
  path: string,
  now: MaybeFile,
  next: Seen & { readonly content: Buffer },
  change: string = randomUUID(),
): Promise<void> {
  placeIn(root, path);
  await mustBeStraight(root, path);
  const work = async (file: string, folder: HeldFolder): Promise<void> => {
    await removeEmptyFolders(file);
    const part = folder.pathOf(partOf(change, path));
    try {
      if (next.state.kind === "link") await symlink(next.content.toString("utf8"), part);
      else await writeNew(part, next.content, next.state.mode);
      await mustStillBe(file, now);
      // `link` refuses a name that is taken, so a file that somebody made in this moment stays. It would follow a symbolic link.
      if (now === null && next.state.kind === "file") await link(part, file);
      // The same for a link: `symlink` refuses a name that is taken, too.
      else if (now === null) await symlink(next.content.toString("utf8"), file);
      else await rename(part, file);
    } catch (error) {
      throw systemCode(error) === "EEXIST" ? changed() : error;
    } finally {
      await unlink(part).catch(() => undefined); // intentionally ignored: after `rename` it is not there any more
    }
  };
  await inPlace(root, path, work, true);
}

export async function takeAway(root: string, path: string, now: FileState): Promise<void> {
  placeIn(root, path);
  await mustBeStraight(root, path);
  await inPlace(root, path, async (file) => {
    await mustStillBe(file, now);
    await unlink(file);
  });
}

async function writeNew(part: string, content: Buffer, mode: number): Promise<void> {
  const flags = fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW;
  const handle = await open(part, flags, 0o600);
  try {
    await handle.writeFile(content);
    await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Another program can still write between this look and the new name. No call of the system closes that moment. */
async function mustStillBe(absolute: string, now: MaybeFile): Promise<void> {
  const seen = await lookAt(absolute);
  if (!isSame(seen?.state ?? null, now)) throw changed();
}

/** Every folder on the way is a real folder or is missing. Through a link the file would be somewhere else. */
async function mustBeStraight(root: string, path: string): Promise<void> {
  const part = await crooked(root, path);
  if (part === null) return;
  throw new RuntimeError("ERR_PATH_KIND", `${part} on the way to the file is no folder`);
}

/** The first thing on the way to a file that is no folder, or null. */
async function crooked(root: string, path: string): Promise<string | null> {
  let folder = root;
  for (const part of path.split("/").slice(0, -1)) {
    folder = join(folder, part);
    const found = await lstatOrNull(folder);
    if (found === null) return null;
    if (!found.isDirectory()) return part;
  }
  return null;
}

/** A folder can have taken the name of the file. It goes only when it has nothing but folders in it. */
async function removeEmptyFolders(absolute: string): Promise<void> {
  if (!(await lstatOrNull(absolute))?.isDirectory()) return;
  const folders = [absolute];
  // What is added here is visited too.
  for (const folder of folders) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory())
        throw new RuntimeError("ERR_PATH_KIND", "a folder with files has its name, so it stays");
      folders.push(join(folder, entry.name));
    }
  }
  // The system refuses a folder that has got a file meanwhile.
  for (const folder of folders.reverse()) await rmdir(folder);
}

async function lstatOrNull(absolute: string) {
  try {
    return await lstat(absolute);
  } catch (error) {
    const code = systemCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

export function systemCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

/** The code of a file, or of a folder on the way to it, that is not what it was a moment ago. */
export const CHANGED = "ERR_FILE_CHANGED";
const changed = () =>
  new RuntimeError(CHANGED, "somebody changed the file, so it was left as it is");
