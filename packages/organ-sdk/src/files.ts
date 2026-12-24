/**
 * Reads a plugin folder as the kernel reads an artifact: every file, sorted by path, with its digest. A link, a device, a pipe, a
 * socket or an empty folder is refused, and a name is kept in Unicode NFC, as the kernel keeps it.
 */

import { createHash } from "node:crypto";
import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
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

/** The files that a plugin folder holds for the SDK itself. They are not part of the plugin's content. */
export const SDK_FILES: ReadonlySet<string> = new Set(["organ.json", "checksums.json"]);

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Every file below `root`, sorted by path. `skip` names the top-level files that are not content. */
export function readFolder(root: string, skip: ReadonlySet<string> = SDK_FILES): PluginFile[] {
  const found: PluginFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort(byName);
    if (entries.length === 0 && prefix !== "") {
      throw new OrganError("ERR_EMPTY_FOLDER", `the folder ${prefix} is empty`);
    }
    for (const entry of entries) {
      const name = nameOf(entry);
      const path = prefix === "" ? name : `${prefix}/${name}`;
      if (prefix === "" && skip.has(name)) continue;
      const place = join(dir, entry.name);
      const kind = lstatSync(place);
      if (kind.isSymbolicLink())
        throw new OrganError("ERR_LINK", `${path} is a link, and links are refused`);
      if (kind.isDirectory()) {
        walk(place, path);
      } else if (kind.isFile()) {
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(readFileSync(place));
        } catch {
          // intentionally ignored: the error is replaced by a refusal that names the file
          throw new OrganError("ERR_FILE_UNREADABLE", `${path} cannot be read`);
        }
        // Every file is read as text: a file that is not text is refused, and nothing is skipped.
        decodeText(path, bytes);
        found.push({
          path,
          bytes,
          sha256: sha256Of(bytes),
          executable: (kind.mode & 0o111) !== 0,
        });
      } else {
        throw new OrganError(
          "ERR_NOT_A_FILE",
          `${path} is a device, pipe or socket, and it is refused`,
        );
      }
    }
  };
  if (!lstatSync(root).isDirectory()) {
    throw new OrganError("ERR_NOT_A_FOLDER", "the plugin is not a folder");
  }
  walk(root, "");
  found.sort((a, b) => compareCodePoints(a.path, b.path));
  return found;
}

function nameOf(entry: Dirent): string {
  const name = entry.name.normalize("NFC");
  if (name === "" || hiddenIn(name)) {
    throw new OrganError(
      "ERR_FILE_NAME",
      "a file name is empty or has a control or hidden character",
    );
  }
  return name;
}

const byName = (a: Dirent, b: Dirent): number => compareCodePoints(a.name, b.name);
