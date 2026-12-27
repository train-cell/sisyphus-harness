/**
 * The one way the WhatsApp channel reads a file that belongs to the owner alone: the owner's rules (`owner.json`) and the device's token.
 * A link, a pipe, a folder, a file of another user, a file that the group or the others can read or write, and a file that is too large
 * are refused, and the refusal names the file. A file that is not there is no file: the caller takes its defaults.
 */
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";

/** A file that is not safe to read. The message names the file by its name only. */
export class OwnerFileError extends Error {
  constructor(file: string, reason: string) {
    super(`${basename(file)} is not right: ${reason}`);
    this.name = "OwnerFileError";
  }
}

/**
 * The text of the file, or null when there is no such file. It must be a plain file of this user, with no rights for the group or the others,
 * and no more than `maxBytes`.
 */
export const readOwnerOnly = (file: string, maxBytes: number): string | null =>
  readPlain(file, maxBytes, { isForOwnerAlone: true });

/**
 * The text of a plain file, or null when there is no such file. The file is opened without following a link and without waiting for a pipe,
 * and only then looked at. A caller that takes orders or keys from the file wants it to be for the owner alone.
 */
export function readPlain(
  file: string,
  maxBytes: number,
  { isForOwnerAlone = false }: { readonly isForOwnerAlone?: boolean } = {},
): string | null {
  let descriptor: number;
  try {
    descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new OwnerFileError(file, "it cannot be opened as a plain file (a link, or no right)");
  }
  try {
    const meta = fstatSync(descriptor);
    if (!meta.isFile()) throw new OwnerFileError(file, "it is not a plain file");
    if (isForOwnerAlone && meta.uid !== process.getuid?.())
      throw new OwnerFileError(file, "it belongs to another user");
    if (isForOwnerAlone && (meta.mode & 0o077) !== 0)
      throw new OwnerFileError(
        file,
        "the group or the others can read or write it; make it for the owner alone (mode 600)",
      );
    if (meta.size > maxBytes) throw new OwnerFileError(file, `it has more than ${maxBytes} bytes`);
    // One byte more than allowed, because the file can grow between the two looks.
    const bytes = Buffer.alloc(maxBytes + 1);
    let length = 0;
    for (;;) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, length);
      if (count === 0) break;
      length += count;
    }
    if (length > maxBytes) throw new OwnerFileError(file, `it has more than ${maxBytes} bytes`);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, length),
      );
    } catch {
      throw new OwnerFileError(file, "it is not UTF-8 text");
    }
  } finally {
    closeSync(descriptor);
  }
}
