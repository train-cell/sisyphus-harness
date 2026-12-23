/**
 * Puts a new version of a file in its place in one step: whoever reads sees the old one or the new one, never a half. It
 * does so only when the file is still the one that the change was made for.
 */

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, link, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { systemCodeOf, ToolError } from "../errors.ts";
import { isRealPlace, moved, type Place } from "./place.ts";
import { digestOf, sha256Of } from "./text-file.ts";

export interface NewVersion {
  readonly place: Place;
  readonly bytes: Buffer;
  /** The digest of the version that it replaces, or null for a new file. */
  readonly before: string | null;
  readonly mode: number;
}

/**
 * The name says what is in it, so whoever finds one after a crash knows that it is ours and what it was for. Its second half
 * is new each time: two that write the same content must not work on one file.
 */
export function partOf(place: Place, after: string): string {
  const own = randomBytes(6).toString("hex");
  return join(dirname(place.absolute), `${markOf(after)}${own}${PART}`);
}

const PART = ".part";
const markOf = (after: string): string => `.${after.slice(0, 32)}.`;

/** The last change of each file, so that a second one looks only after the first is done. */
const WRITERS = new Map<string, Promise<void>>();

/**
 * One at a time for each file. This holds within this process. Another program can still write in the moment between the look
 * at the digest and the new name, and no call of the system closes that.
 */
async function alone(path: string, work: () => Promise<void>): Promise<void> {
  const mine = (WRITERS.get(path) ?? Promise.resolve()).then(work);
  const over = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
  WRITERS.set(path, over);
  try {
    await mine;
  } finally {
    if (WRITERS.get(path) === over) WRITERS.delete(path);
  }
}

export async function replaceFile(version: NewVersion, signal: AbortSignal): Promise<void> {
  const { place, bytes, before, mode } = version;
  const folder = dirname(place.absolute);
  mayGoOn(signal);
  await makeFolders(folder).catch((error: unknown) => {
    throw error instanceof ToolError ? error : unwritable(place, error);
  });
  const part = partOf(place, sha256Of(bytes));
  await writePart(part, version, mode);
  try {
    await alone(place.absolute, async () => {
      mayGoOn(signal);
      if (!(await isRealPlace(folder))) throw moved();
      if (before === null) {
        // `link` refuses a name that is taken, so a file that somebody made meanwhile stays.
        await link(part, place.absolute);
        return;
      }
      // A new name would go over a file that nobody may write. Its rights are the word of its owner.
      if ((await digestOf(place)) !== before) throw stale(place);
      await access(place.absolute, constants.W_OK);
      await rename(part, place.absolute);
    });
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (systemCodeOf(error) === "EEXIST") throw stale(place);
    throw unwritable(place, error);
  } finally {
    await unlink(part).catch(() => undefined); // intentionally ignored: after `rename` it is not there any more
  }
  await flushFolder(folder);
}

/** Looks whether a change would be made now. Whoever changes several files asks this for all of them before the first one. */
export async function couldReplace({
  place,
  before,
}: Pick<NewVersion, "place" | "before">): Promise<void> {
  if ((await digestOf(place)) !== before) throw stale(place);
  if (before === null) return;
  if (!(await isRealPlace(dirname(place.absolute)))) throw moved();
  await access(place.absolute, constants.W_OK).catch((error: unknown) => {
    throw unwritable(place, error);
  });
}

function mayGoOn(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before the file was changed", "none");
}

/** Level by level, each one only in a folder that is really there: a link on the way would lead to a place nobody judged. */
async function makeFolders(folder: string): Promise<void> {
  const missing: string[] = [];
  let head = folder;
  while (!(await isThere(head))) {
    missing.unshift(head);
    head = dirname(head);
  }
  if (!(await isRealPlace(head))) throw moved();
  for (const path of missing) {
    try {
      await mkdir(path);
    } catch (error) {
      if (systemCodeOf(error) !== "EEXIST") throw error;
    }
    if (!(await isRealPlace(path))) throw moved();
  }
}

/** Also true for a link that leads nowhere. */
async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (systemCodeOf(error) === "ENOENT") return false;
    throw error;
  }
}

async function writePart(part: string, { place, bytes }: NewVersion, mode: number): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  try {
    const handle = await open(part, flags, 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await unlink(part).catch(() => undefined); // intentionally ignored: it was perhaps never made
    throw unwritable(place, error);
  }
}

/** The new name itself is on the disk only after this. Some file systems cannot do it, and then the name comes a little later. */
async function flushFolder(folder: string): Promise<void> {
  try {
    const handle = await open(folder, constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // intentionally ignored: the file has its new content already, and that is what the caller is told
  }
}

/** Removes what a killed worker left beside the file. Only files with the name of this very content. */
export async function removeParts(place: Place, after: string): Promise<void> {
  const folder = dirname(place.absolute);
  try {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const isPart = entry.name.startsWith(markOf(after)) && entry.name.endsWith(PART);
      if (isPart && entry.isFile()) await unlink(join(folder, entry.name));
    }
  } catch {
    // intentionally ignored: a left-over file harms nobody, and without the folder there is none
  }
}

export function stale(place: Place): ToolError {
  const text = `${basename(place.relative)} is not the version that this change was made for. Nothing was written. Read it again.`;
  return new ToolError("ERR_STALE_BASE", text, "none");
}

function unwritable(place: Place, error: unknown): ToolError {
  const code = systemCodeOf(error);
  const why = code === "" ? "" : ` The system says ${code}.`;
  return new ToolError("ERR_FILE_UNWRITABLE", `${place.relative} was not written.${why}`, "none");
}
