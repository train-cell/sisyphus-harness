/**
 * A folder that stays the same one while something is done in it. A command can run at this moment and exchange a folder of the
 * project for a link, and Node can only name a file by its whole path. So the folder is opened first, then looked at, and its files
 * are named through the open folder itself.
 */
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { systemCodeOf } from "../errors.ts";
import { moved, type Place } from "./place.ts";

export interface HeldFolder {
  /** The path of a file in this folder, whatever name the folder has by now. */
  readonly pathOf: (name: string) => string;
  /** The new names in it are on the disk after this. */
  readonly flush: () => Promise<void>;
  readonly close: () => Promise<void>;
}

const FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** The folder of this path, which has to be a real one: no part of it is a link. With `make` the missing ones are made. */
export async function holdFolder(path: string, make = false): Promise<HeldFolder> {
  if (!make) return await holdReal(path);
  const missing: string[] = [];
  let head = path;
  while (!(await isThere(head))) {
    missing.unshift(basename(head));
    head = dirname(head);
  }
  let folder = await holdReal(head);
  for (const name of missing) {
    const above = folder;
    try {
      await mkdir(above.pathOf(name)).catch((error: unknown) => {
        if (systemCodeOf(error) !== "EEXIST") throw error;
      });
      folder = await openFolder(above.pathOf(name));
    } finally {
      await above.close();
    }
  }
  // Somebody can have moved one of them on the way down. Then this is not the place that was judged.
  return await ifStillAt(path, folder);
}

/**
 * The folder of a place, or the one above it, reached name by name from the top of the project: each folder is opened through the one that
 * is open already, and a link is followed nowhere. So a folder on the way that is a link at this moment leads to no other place, also when
 * it is a folder again a moment later and every look at the path says so.
 */
export async function holdInside(place: Place, which: "itself" | "above"): Promise<HeldFolder> {
  const names = place.relative === "." ? [] : place.relative.split("/");
  // `resolve` takes the last slash away: with it the system would follow a link.
  const root = resolve(
    names.length > 0 ? place.absolute.slice(0, -place.relative.length) : place.absolute,
  );
  if (which === "above") names.pop();
  let folder = await openFolder(root);
  for (const name of names) {
    const above = folder;
    try {
      folder = await openFolder(above.pathOf(name));
    } finally {
      await above.close();
    }
  }
  return folder;
}

const holdReal = async (path: string) => await ifStillAt(path, await openFolder(path));

interface OpenFolder extends HeldFolder {
  readonly isAt: (path: string) => Promise<boolean>;
}

async function ifStillAt(path: string, folder: OpenFolder): Promise<OpenFolder> {
  if (await folder.isAt(path)) return folder;
  await folder.close();
  throw moved();
}

async function openFolder(path: string): Promise<OpenFolder> {
  const handle = await open(path, FLAGS).catch((error: unknown) => {
    // A link, or a file that took its place.
    throw ["ELOOP", "ENOTDIR"].includes(systemCodeOf(error)) ? moved() : error;
  });
  try {
    const { dev, ino } = await handle.stat({ bigint: true });
    const own = await ownPath(handle, dev, ino);
    const isAt = async (place: string): Promise<boolean> => {
      try {
        const now = await lstat(place, { bigint: true });
        return now.dev === dev && now.ino === ino && (await realpath(place)) === place;
      } catch {
        // intentionally ignored: a path that cannot be followed is not the one that was judged
        return false;
      }
    };
    return {
      pathOf: (name) => join(own ?? path, name),
      flush: () => handle.sync(),
      close: () => handle.close(),
      isAt,
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/**
 * With this before a path macOS follows no link on the whole way, whatever is done with the path. It needs that: it makes a path out of
 * the number of a folder and walks along it name by name, and a folder that is exchanged for a link in between led to the other place.
 */
const NO_LINK = "/.nofollow";

/**
 * A path that leads to the open folder and to no other: macOS has one for each number of a file, Linux one for each open file.
 * Null on a disk without such numbers, like some disks of other computers. There a folder can be exchanged between two looks.
 */
async function ownPath(handle: FileHandle, dev: bigint, ino: bigint): Promise<string | null> {
  if (process.platform === "linux") return `/proc/self/fd/${handle.fd}`;
  // The top of the disk answers for the whole disk. No command can move that, so none can choose the weaker way. A macOS that is too old to
  // know the word for "no link" has the numbers alone.
  for (const before of [NO_LINK, ""]) {
    const hasNumbers = await stat(`${before}/.vol/${dev}/2`).then(
      () => true,
      () => false,
    );
    if (hasNumbers) return `${before}/.vol/${dev}/${ino}`;
  }
  return null;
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
