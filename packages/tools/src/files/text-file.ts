/** A text file of the project as it is now, with the digest that says which content an edit was made for. */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename } from "node:path";
import { systemCodeOf, ToolError } from "../errors.ts";
import { holdInside } from "./held-folder.ts";
import { isRealPlace, moved, type Place, unreadable } from "./place.ts";

export interface TextFile {
  readonly place: Place;
  /** The content without the mark of the byte order. */
  readonly text: string;
  readonly sha256: string;
  /** The rights of the file, which a new version keeps. */
  readonly mode: number;
  readonly hasMark: boolean;
  /** The end of most lines. */
  readonly lineEnd: "\n" | "\r\n";
}

export const MAX_FILE_BYTES = 8 << 20;
const MARK = "\ufeff";

export const sha256Of = (bytes: Buffer | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The file, or null when there is none. */
export async function readTextFile(place: Place): Promise<TextFile | null> {
  const found = await readBytes(place);
  if (found === null) return null;
  const all = textIn(found.bytes);
  const hasMark = all.startsWith(MARK);
  const text = hasMark ? all.slice(1) : all;
  const ends = text.split("\n").length - 1;
  const long = text.split("\r\n").length - 1;
  return {
    place,
    text,
    sha256: sha256Of(found.bytes),
    mode: found.mode,
    hasMark,
    lineEnd: long * 2 > ends ? "\r\n" : "\n",
  };
}

/** A whole new text with the line ends that the file has. Whoever wrote it has perhaps never seen them. */
export function withEndsOf(file: Pick<TextFile, "lineEnd"> | null, text: string): string {
  return file?.lineEnd === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text;
}

/** The bytes of a new version, with the mark that the file has. */
export function bytesOf(file: Pick<TextFile, "hasMark">, text: string): Buffer {
  return Buffer.from(file.hasMark ? MARK + text : text, "utf8");
}

/** The bytes of a file that is no text, for example of a picture. */
export const readFileBytes = async (
  place: Place,
  most: number = MAX_FILE_BYTES,
): Promise<Buffer | null> => (await readBytes(place, most))?.bytes ?? null;

export async function digestOf(place: Place): Promise<string | null> {
  const found = await readBytes(place);
  return found === null ? null : sha256Of(found.bytes);
}

/** The file itself, opened through the folders that were judged. Null when there is none. */
async function openIn(place: Place): Promise<FileHandle | null> {
  // No link at the end, and no wait for the other side of a pipe.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  try {
    if (place.relative === ".") return await open(place.absolute, flags);
    const folder = await holdInside(place, "above");
    try {
      return await open(folder.pathOf(basename(place.absolute)), flags);
    } finally {
      await folder.close();
    }
  } catch (error) {
    if (error instanceof ToolError) throw error;
    const code = systemCodeOf(error);
    if (code === "ENOENT") return null;
    if (code === "ELOOP") throw moved();
    throw unreadable(code);
  }
}

async function readBytes(
  place: Place,
  most: number = MAX_FILE_BYTES,
): Promise<{ bytes: Buffer; mode: number } | null> {
  const handle = await openIn(place);
  if (handle === null) return null;
  try {
    const status = await handle.stat();
    if (status.isDirectory()) {
      throw new ToolError(
        "ERR_PATH_KIND",
        `${place.relative} is a folder. List it with bash: ls`,
        "none",
      );
    }
    if (!status.isFile()) {
      throw new ToolError("ERR_PATH_KIND", `${place.relative} is no ordinary file`, "none");
    }
    if (status.size > most) {
      const text = `${place.relative} has ${status.size} bytes, more than ${most}. Look at a part of it with bash.`;
      throw new ToolError("ERR_FILE_TOO_LARGE", text, "none");
    }
    const bytes = await handle.readFile();
    // The kernel has judged this path before it was opened.
    if (!(await isRealPlace(place.absolute))) throw moved();
    return { bytes, mode: status.mode & 0o777 };
  } finally {
    await handle.close();
  }
}

/** How a text with other letters is told, such as an older Greek one of Windows. Only its own table knows them, and a guess would show other words. */
export const OTHER_LETTERS = "this file is no text in UTF-8";
const otherLetters = (from: string) =>
  new ToolError(
    "ERR_FILE_BINARY",
    `${OTHER_LETTERS}. When it is an older text, make a copy that can be read, for a Greek one: iconv -f ${from} -t UTF-8 OLD > NEW`,
    "none",
  );
/** With one of these a text in UTF-16 begins. */
const hasWideMark = (bytes: Buffer) => /^(?:fffe|feff)$/.test(bytes.subarray(0, 2).toString("hex"));

/** Whether a file that begins so may be a text with other letters. Only whoever reads the whole of it knows. */
export function mayHaveOtherLetters(head: Buffer): boolean {
  if (hasWideMark(head)) return true;
  if (head.includes(0)) return false;
  try {
    // The last letter may be cut.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return false;
  } catch {
    // intentionally ignored: that is the finding
    return true;
  }
}

function textIn(bytes: Buffer): string {
  if (hasWideMark(bytes)) throw otherLetters("UTF-16");
  if (bytes.includes(0)) throw new ToolError("ERR_FILE_BINARY", "this file is no text", "none");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // intentionally ignored: bytes that are no UTF-8 are the finding itself
    throw otherLetters("ISO-8859-7");
  }
}

/** The lines without their ends. A last line without an end counts, and an empty text has none. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (text.endsWith("\n")) lines.pop();
  return lines;
}
