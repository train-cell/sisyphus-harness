/** Small files that decide what may run: read without following a link, and written in one step. */
import { constants } from "node:fs";
import { type FileHandle, open, rename, rm } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { HookError, isMissing } from "./errors.ts";

/** The whole text. A link, a folder, a file that is too long and bytes that are no text are refused with `code`. */
export async function readText(path: string, maxBytes: number, code: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return await textOf(file, maxBytes, code);
  } finally {
    await file.close();
  }
}

async function textOf(file: FileHandle, maxBytes: number, code: string): Promise<string> {
  const { size } = await regular(file, code);
  if (size > maxBytes) throw new HookError(code, `the file has more than ${maxBytes} bytes`);
  // One byte more than allowed, because the file can grow between the two looks.
  const bytes = Buffer.alloc(maxBytes + 1);
  let length = 0;
  for (;;) {
    const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (length > maxBytes) throw new HookError(code, `the file has more than ${maxBytes} bytes`);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, length),
    );
  } catch {
    throw new HookError(code, "the file is no UTF-8 text");
  }
}

async function regular(file: FileHandle, code: string) {
  const meta = await file.stat();
  if (!meta.isFile()) throw new HookError(code, "it is no regular file");
  return meta;
}

/**
 * A file of the owner that gives rights. It counts only when nobody else can write it, as in the kernel. Null when it is not
 * there.
 */
export async function readOwned(
  path: string,
  maxBytes: number,
  code: string,
): Promise<string | null> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isMissing(error)) return null;
    throw new HookError(code, "the file cannot be opened");
  }
  try {
    const { uid, mode } = await regular(file, code);
    const own = uid === 0 || uid === process.getuid?.();
    if (!own || (mode & 0o022) !== 0) throw new HookError(code, "others can change the file");
    return await textOf(file, maxBytes, code);
  } finally {
    await file.close();
  }
}

const WAIT_MS = 2_000;
const LOOK_AGAIN_MS = 25;

/**
 * Replaces a file by a new one, whole or not at all. `change` gets the text of now. The new file is also the lock: while it is
 * there nobody else changes the file, so two acts at the same moment lose nothing.
 */
export async function changeFile(
  path: string,
  maxBytes: number,
  code: string,
  change: (text: string | null) => string,
): Promise<void> {
  const next = `${path}.new`;
  const file = await openAlone(next);
  try {
    try {
      const text = change(await readOwned(path, maxBytes, code));
      if (Buffer.byteLength(text) > maxBytes)
        throw new HookError(code, "the file would be too long");
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(next, path);
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

async function openAlone(path: string): Promise<FileHandle> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      return await open(path, "wx", 0o600);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      if (Date.now() > until) {
        const text = `somebody else is changing the hooks. If that is not so, remove ${path}`;
        throw new HookError("ERR_HOOK_BUSY", text);
      }
      await pause(LOOK_AGAIN_MS);
    }
  }
}
