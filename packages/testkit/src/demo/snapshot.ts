/**
 * File hashes for the demo: a snapshot of a folder tree, and the hash of one file. The demo uses them to
 * prove that nothing was touched, and the scorer uses them to read the final files.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type TreeEntry = readonly [relativePath: string, sha256: string];

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Every regular file under root, sorted by path. Folders named in skip are left out at the top level. */
export function snapshotTree(root: string, skip: readonly string[] = []): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const walk = (folder: string, prefix: string, topLevel: boolean): void => {
    for (const name of readdirSync(folder).sort()) {
      if (topLevel && skip.includes(name)) continue;
      const path = join(folder, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      if (statSync(path).isDirectory()) walk(path, rel, false);
      else entries.push([rel, sha256File(path)]);
    }
  };
  walk(root, "", true);
  return entries;
}

export function sameTree(left: readonly TreeEntry[], right: readonly TreeEntry[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
