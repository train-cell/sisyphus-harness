/**
 * The first bytes of a file of a folder, for a reader that shows an excerpt of a new file. Only an ordinary file of the folder is read: a
 * link, a pipe, a device, a folder, a name outside the folder and a missing name are null. The open never waits: a pipe is opened without a
 * writer and refused by its kind, and a file that is put in another place after the open is refused by its name.
 */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { systemCodeOf } from "../errors.ts";

export async function readHeadInside(
  folder: string,
  name: string,
  most: number,
): Promise<Buffer | null> {
  const place = join(folder, name);
  try {
    const home = await realpath(folder);
    const parent = await realpath(dirname(place));
    if (parent !== home && !parent.startsWith(`${home}${sep}`)) return null;
    const handle = await open(
      place,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY,
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) return null;
      const named = await lstat(place);
      if (named.ino !== opened.ino || named.dev !== opened.dev) return null;
      const bytes = Buffer.alloc(Math.min(opened.size, most));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      return bytes.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    // A name that is gone, a link at the end (the open refuses it), or a part that is no folder: not a file of the folder.
    const code = systemCodeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null;
    throw error;
  }
}
