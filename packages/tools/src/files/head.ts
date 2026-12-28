/**
 * The first bytes of a file of a folder, for a reader that shows an excerpt of a new file. Only an ordinary file of the folder is read: a
 * link, a pipe, a device, a folder, a name outside the folder and a missing name are null. The open never waits: a pipe is opened without a
 * writer and refused by its kind. The file is opened through its folder, which is reached name by name from the top and held open, so a
 * folder that is exchanged for a link meanwhile leads to no file of another place.
 */
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { codeOf, systemCodeOf } from "../errors.ts";
import { holdInside } from "./held-folder.ts";

const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;

export async function readHeadInside(
  folder: string,
  name: string,
  most: number,
): Promise<Buffer | null> {
  // Nothing goes up, and no name is empty.
  if (name.split("/").some((part) => ["", ".", ".."].includes(part))) return null;
  try {
    const place = { absolute: join(await realpath(folder), name), relative: name };
    const held = await holdInside(place, "above");
    try {
      return await headOf(held.pathOf(basename(name)), most);
    } finally {
      await held.close();
    }
  } catch (error) {
    // A name that is gone, a link on the way or at the end, or a part that is no folder: not a file of the folder.
    if (codeOf(error, "") === "ERR_PATH_CHANGED") return null;
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(systemCodeOf(error))) return null;
    throw error;
  }
}

async function headOf(path: string, most: number): Promise<Buffer | null> {
  const handle = await open(path, FLAGS);
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return null;
    const bytes = Buffer.alloc(Math.min(opened.size, most));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
