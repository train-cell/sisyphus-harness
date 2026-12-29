/**
 * One change of a file of the person after the other, also when the terminal and two pages make them. Each change reads the file and writes
 * it as a whole, so without a turn the second one would write over what the first one has just said it did. The turn is a lock in the
 * kernel, which ends with the connection: a program that dies in between keeps nobody out.
 */
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { KernelError } from "@harness/protocol";
import { locked } from "@harness/runtime";
import { codeOf } from "./cause.ts";
import { Refused } from "./errors.ts";
import type { KernelDoor } from "./kernel.ts";

const MB = 1_000_000;
/** With less than this the kernel begins nothing new (`DEFAULT_MIN_FREE_BYTES` of the ledger), and a disk that takes no file can still have a few MB. */
const NEARLY_NONE = 64 * 1024 * 1024;
/** What the system says when there is no room for a file, or no more for this user. */
const NO_ROOM: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT"]);

/** The free bytes on the disk of this folder. */
export async function roomAt(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}

export async function inTurn<T>(
  kernel: Pick<KernelDoor, "system"> & Partial<Pick<KernelDoor, "appHome">>,
  file: string,
  change: () => Promise<T>,
  room: typeof roomAt = roomAt,
): Promise<T> {
  const { appHome = "" } = kernel;
  let hasBegun = false;
  try {
    return await locked(await kernel.system(), file, new AbortController().signal, () => {
      hasBegun = true;
      return change();
    });
  } catch (error) {
    // The kernel makes a file for each turn. When it cannot, it says only that something went wrong inside it.
    const mayBeRoom = !hasBegun && error instanceof KernelError && error.code === "ERR_INTERNAL";
    if (!mayBeRoom && !NO_ROOM.has(codeOf(error))) throw error;
    const left = await room(appHome).catch(() => null); // intentionally ignored: then the first error is what is known
    if (mayBeRoom && (left === null || left >= NEARLY_NONE)) throw error;
    const much = left === null ? "" : ` (${Math.floor(left / MB)} MB are left)`;
    throw new Refused(
      "ERR_LOW_DISK",
      `the disk is full${much}, so ${join(appHome, file)} was not written and stays as it was. Make room, and then do it again`,
    );
  }
}
