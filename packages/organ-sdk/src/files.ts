/**
 * Reads a plugin folder as the kernel reads an artifact: every file, sorted by path, with its digest. A link, a device, a pipe, a
 * socket or an empty folder is refused, and a name is kept in Unicode NFC, as the kernel keeps it.
 */

import { createHash } from "node:crypto";
import { type Dirent, lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { compareCodePoints } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import type { RingFile } from "./ring.ts";
import { decodeText, hiddenIn } from "./scan.ts";

/** A file of a plugin with its digest, the way the manifest lists it. */
export interface PluginFile extends RingFile {
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

/** The list of checksums, which the SDK writes when it packs a folder. */
export const CHECKSUMS_FILE = "checksums.json";
export const MANIFEST_FILE = "organ.json";
/** Most files of a plugin, and most bytes in all of them. A folder with more is refused before it is read. */
export const MOST_FILES = 256;
export const MOST_BYTES = 4 << 20;
/** The longest name of a file with its folders. All names together go to the host of a plugin in one command. */
const MOST_NAME_BYTES = 512;

/** What makes a folder a repository of git, as a folder or as a file that leads to one. */
const HISTORY = ".git";

/** The files that a plugin folder holds for the SDK itself. They are not part of the plugin's content. */
export const SDK_FILES: ReadonlySet<string> = new Set([MANIFEST_FILE, CHECKSUMS_FILE]);

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The text of a file that the SDK keeps beside the content, or null when it is not there. It is looked at like the content: no link is
 * followed, and what is no file of the folder is refused.
 */
export function readOwn(folder: string, name: string): string | null {
  const place = join(folder, name);
  let kind: Stats;
  try {
    kind = lstatSync(place);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw new OrganError("ERR_FILE_UNREADABLE", `${name} cannot be read`);
  }
  return decodeText(name, readPlain(place, name, kind, MOST_BYTES));
}

/** The bytes of one file, which may have `room` bytes at most. */
function readPlain(place: string, path: string, kind: Stats, room: number): Uint8Array {
  if (kind.isSymbolicLink())
    throw new OrganError("ERR_LINK", `${path} is a link, and links are refused`);
  if (!kind.isFile())
    throw new OrganError(
      "ERR_NOT_A_FILE",
      `${path} is a device, pipe or socket, and it is refused`,
    );
  if (kind.size > room)
    throw new OrganError(
      "ERR_TOO_LARGE",
      `with ${path} the plugin has more than ${MOST_BYTES} bytes`,
    );
  try {
    return new Uint8Array(readFileSync(place));
  } catch {
    // intentionally ignored: the error is replaced by a refusal that names the file
    throw new OrganError("ERR_FILE_UNREADABLE", `${path} cannot be read`);
  }
}

/**
 * A name as the disk of a Mac compares it: two names that become the same here open one file there. By way of the capitals, because an old long s (`ſ`)
 * has the capital of an s and `ß` has two, and a small letter alone does not show it. That takes a few names for one that are two there, `ı` and `i`.
 */
export const oneOnDisk = (path: string): string =>
  path.toLowerCase().toUpperCase().toLowerCase().normalize("NFC").replaceAll("ς", "σ");

/** Puts a path to the names of a folder, and refuses one that is the same file as another on many computers. */
export function takeName(names: Set<string>, path: string): void {
  const name = oneOnDisk(path);
  if (names.has(name))
    throw new OrganError("ERR_FILE_NAME", `${path} and another name differ only by case`);
  names.add(name);
}

/** Every file below `root`, sorted by path. `skip` names the top-level files that are not content. */
export function readFolder(root: string, skip: ReadonlySet<string> = SDK_FILES): PluginFile[] {
  const found: PluginFile[] = [];
  const names = new Set<string>();
  let room = MOST_BYTES;
  const walk = (dir: string, prefix: string): void => {
    const entries = entriesOf(dir, prefix).sort(byName);
    if (entries.length === 0 && prefix !== "") {
      throw new OrganError("ERR_EMPTY_FOLDER", `the folder ${prefix} is empty`);
    }
    for (const entry of entries) {
      const name = nameOf(entry);
      const path = prefix === "" ? name : `${prefix}/${name}`;
      if (Buffer.byteLength(path) > MOST_NAME_BYTES)
        throw new OrganError("ERR_FILE_NAME", `a name has more than ${MOST_NAME_BYTES} bytes`);
      if (prefix === "" && skip.has(name)) continue;
      // Nothing is left out without a word, and nobody finds the way out in "it has a zero byte".
      if (name.toLowerCase() === HISTORY)
        throw new OrganError(
          "ERR_FILE_NAME",
          `the history of git lies in it (${path}), and every file of the folder would belong to it. Give a copy of the folder without ${path}`,
        );
      const place = join(dir, entry.name);
      const kind = kindOf(place, path);
      if (kind.isDirectory()) {
        walk(place, path);
        continue;
      }
      if (found.length === MOST_FILES)
        throw new OrganError("ERR_TOO_LARGE", `the plugin has more than ${MOST_FILES} files`);
      takeName(names, path);
      const bytes = readPlain(place, path, kind, room);
      room -= bytes.length;
      // Every file is read as text: a file that is not text is refused, and nothing is skipped.
      decodeText(path, bytes);
      found.push({ path, bytes, sha256: sha256Of(bytes), executable: (kind.mode & 0o111) !== 0 });
    }
  };
  if (!lstatSync(root).isDirectory()) {
    throw new OrganError("ERR_NOT_A_FOLDER", "the plugin is not a folder");
  }
  walk(root, "");
  found.sort((a, b) => compareCodePoints(a.path, b.path));
  return found;
}

function kindOf(place: string, path: string): Stats {
  try {
    return lstatSync(place);
  } catch {
    // intentionally ignored: the error is replaced by a refusal that names the file
    throw new OrganError("ERR_FILE_UNREADABLE", `${path} cannot be read`);
  }
}

function entriesOf(dir: string, path: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    // intentionally ignored: the error is replaced by a refusal that names the folder
    throw new OrganError("ERR_FILE_UNREADABLE", `the folder ${path || "."} cannot be read`);
  }
}

/** A name as the kernel keeps it. What the kernel refuses in a name is refused here too, before anything is started. */
function nameOf(entry: Dirent): string {
  const name = entry.name.normalize("NFC");
  if (/[\\\t\r\n]/u.test(name) || hiddenIn(name)) {
    throw new OrganError(
      "ERR_FILE_NAME",
      "a file name has a backslash, a line break or a sign that nobody sees",
    );
  }
  return name;
}

const byName = (a: Dirent, b: Dirent): number => compareCodePoints(a.name, b.name);
