/**
 * A file of the project as it is now. A command of a run can exchange a folder for a link at any moment, so the file is opened through its
 * folder, which is reached name by name from the top of the project and held open (`holdInside`). No link on the way is followed.
 */
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readlink, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { type HeldFolder, holdInside, ToolError } from "@harness/tools";

export type Found =
  | { readonly kind: "nothing" }
  /** A folder on the way is a link, or no folder any more. What lies behind it is not looked at. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "folder" }
  /** A pipe, a device, a socket, or a link to a pipe. Whoever opens one waits for the other side. */
  | { readonly kind: "other" }
  | { readonly kind: "link"; readonly to: string }
  /** Larger than what was asked for. */
  | { readonly kind: "big" }
  | { readonly kind: "file"; readonly bytes: Buffer; readonly isProgram: boolean };

/** What this path of the project is, with the bytes of a file that has at most so many. */
export const inFolder = (root: string, path: string, most: number): Promise<Found> =>
  held<Found>(
    root,
    path,
    { gone: { kind: "nothing" }, elsewhere: { kind: "elsewhere" } },
    async (place) => {
      const seen = await statAt(place);
      if (seen === null) return { kind: "nothing" };
      if (seen.isDirectory()) return { kind: "folder" };
      if (seen.isSymbolicLink()) {
        if (await isPipe(join(root, path))) return { kind: "other" };
        return linkAt(place);
      }
      if (!seen.isFile()) return { kind: "other" };
      return opened<Found>(place, { kind: "other" }, async (file, now) => {
        if (now.size > most) return { kind: "big" };
        const bytes = await file.readFile();
        // It can have grown since.
        if (bytes.length > most) return { kind: "big" };
        return { kind: "file", bytes, isProgram: (now.mode & 0o100) !== 0 };
      });
    },
  );

/** Null for what is not there, and for what is no plain file. */
export const digestOf = (root: string, path: string): Promise<string | null> =>
  held<string | null>(root, path, { gone: null, elsewhere: null }, async (place) => {
    if ((await statAt(place))?.isFile() !== true) return null;
    return opened<string | null>(place, null, async (file) => {
      const hash = createHash("sha256");
      await pipeline(file.createReadStream({ autoClose: false }), hash);
      return hash.digest("hex");
    });
  });

/** What to answer when the folder of a file is not there, and when it is not the one of the project. */
interface Otherwise<T> {
  readonly gone: T;
  readonly elsewhere: T;
}

async function held<T>(
  root: string,
  path: string,
  { gone, elsewhere }: Otherwise<T>,
  look: (place: string) => Promise<T>,
): Promise<T> {
  // No name of git goes up. A record that does names no file of the project.
  if (path.split("/").some((name) => name === "" || name === "." || name === ".."))
    return elsewhere;
  let folder: HeldFolder;
  try {
    folder = await holdInside({ absolute: join(root, path), relative: path }, "above");
  } catch (error) {
    if (error instanceof ToolError && error.code === "ERR_PATH_CHANGED") return elsewhere;
    if (codeOf(error) === "ENOENT") return gone;
    throw error;
  }
  try {
    return await look(folder.pathOf(basename(path)));
  } catch (error) {
    // The folder was a link at this moment, and no link is followed.
    if (codeOf(error) === "ELOOP") return elsewhere;
    throw error;
  } finally {
    await folder.close();
  }
}

/** Opens a plain file without following a link and without waiting for the other side of a pipe. `other`: it is none any more. */
async function opened<T>(
  place: string,
  other: T,
  read: (file: FileHandle, now: Stats) => Promise<T>,
): Promise<T> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let file: FileHandle;
  try {
    file = await open(place, flags);
  } catch (error) {
    if (["ELOOP", "ENOENT"].includes(codeOf(error))) return other;
    throw error;
  }
  try {
    const now = await file.stat();
    return now.isFile() ? await read(file, now) : other;
  } finally {
    await file.close();
  }
}

/** Null when nothing is there. Every other failure is said, because "deleted" would be wrong then. */
async function statAt(place: string): Promise<Stats | null> {
  try {
    return await lstat(place);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(codeOf(error))) return null;
    throw error;
  }
}

/** Where a link leads. It can be gone since the look at it, or something else can have its name. */
async function linkAt(place: string): Promise<Found> {
  try {
    return { kind: "link", to: await readlink(place) };
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { kind: "nothing" };
    if (codeOf(error) === "EINVAL") return { kind: "other" };
    throw error;
  }
}

/** Whether a link leads to a pipe. This follows the link, so it is asked of the path itself, and nothing is opened. */
async function isPipe(place: string): Promise<boolean> {
  try {
    return (await stat(place)).isFIFO();
  } catch {
    // intentionally ignored: a link that leads nowhere is a link all the same
    return false;
  }
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";
