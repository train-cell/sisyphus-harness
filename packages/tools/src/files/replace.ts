/**
 * Puts a new version of a file in its place in one step: whoever reads sees the old one or the new one, never a half. It
 * does so only when the file is still the one that the change was made for.
 */
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { systemCodeOf, ToolError } from "../errors.ts";
import type { Place } from "./place.ts";
import { digestOf, moved, sha256Of } from "./text-file.ts";

export interface NewVersion {
  readonly place: Place;
  readonly bytes: Buffer;
  /** The digest of the version that it replaces, or null for a new file. */
  readonly before: string | null;
  readonly mode: number;
}

/** The name says what is in it, so whoever finds one after a crash knows that it is ours and what it was for. */
export function partOf(place: Place, after: string): string {
  return join(dirname(place.absolute), `.${after.slice(0, 32)}.part`);
}

export async function replaceFile(version: NewVersion, signal: AbortSignal): Promise<void> {
  const { place, bytes, before, mode } = version;
  const folder = dirname(place.absolute);
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    throw unwritable(place, error);
  }
  if ((await realpath(folder).catch(() => "")) !== folder) throw moved();
  const part = partOf(place, sha256Of(bytes));
  await writePart(part, version, mode);
  try {
    if (signal.aborted)
      throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before the file was changed", "none");
    if (before === null) {
      // `link` refuses a name that is taken, so a file that somebody made meanwhile stays.
      await link(part, place.absolute);
    } else {
      if ((await digestOf(place)) !== before) throw stale(place);
      await rename(part, place.absolute);
    }
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (systemCodeOf(error) === "EEXIST") throw stale(place);
    throw unwritable(place, error);
  } finally {
    await unlink(part).catch(() => undefined); // intentionally ignored: after `rename` it is not there any more
  }
  await flushFolder(folder);
}

async function writePart(part: string, { place, bytes }: NewVersion, mode: number): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const make = async () => {
    const handle = await open(part, flags, 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  try {
    await make().catch(async (error: unknown) => {
      if (systemCodeOf(error) !== "EEXIST") throw error;
      // A worker that was killed has left it. Its name has the digest of this very content.
      await unlink(part);
      await make();
    });
  } catch (error) {
    if (systemCodeOf(error) !== "EEXIST") {
      await unlink(part).catch(() => undefined); // intentionally ignored: it was perhaps never made
    }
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

/** Removes what a killed worker left beside the file. Only a file with the name of this very content. */
export async function removePart(place: Place, after: string): Promise<void> {
  const part = partOf(place, after);
  const isFile = await lstat(part).then(
    (status) => status.isFile(),
    () => false,
  );
  if (isFile) await unlink(part).catch(() => undefined); // intentionally ignored: a left-over file harms nobody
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
