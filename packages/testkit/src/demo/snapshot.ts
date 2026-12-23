/**
 * File hashes for the demo: a snapshot of a folder tree, and the hash of one file. The demo uses them to
 * prove that nothing was touched, and the scorer uses them to read the final files.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export type TreeEntry = readonly [relativePath: string, sha256: string];

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Every file under root, sorted by path. `skip` gets the relative path of a file or folder. */
export function snapshotTree(
  root: string,
  skip: (rel: string) => boolean = () => false,
): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const walk = (folder: string, prefix: string): void => {
    const items = readdirSync(folder, { withFileTypes: true });
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(folder, item.name);
      const rel = `${prefix}${item.name}`;
      if (skip(rel)) continue;
      if (item.isDirectory()) walk(path, `${rel}/`);
      else if (item.isSymbolicLink()) entries.push([rel, sha256Text(`link ${readlinkSync(path)}`)]);
      else entries.push([rel, sha256File(path)]);
    }
  };
  walk(root, "");
  return entries;
}

export function sameTree(left: readonly TreeEntry[], right: readonly TreeEntry[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** True for the folder itself and for everything in it. Both paths are relative to the same root. */
export function isInside(path: unknown, folder: string): boolean {
  return typeof path === "string" && (path === folder || path.startsWith(`${folder}/`));
}
