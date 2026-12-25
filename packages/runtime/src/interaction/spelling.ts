/**
 * Which names mean the same file. Most disks of a Mac do not tell `a.txt` from `A.txt`, nor the two forms that Unicode has for a letter
 * with an accent: git lists the one form, and the disk can have the other. Whoever takes two spellings for two files takes the one file
 * away that a person has.
 */
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

/** Two paths with the same key are one file. */
export type KeyOf = (path: string) => string;

export async function keysOn(root: string): Promise<KeyOf> {
  const isMac = process.platform === "darwin";
  const hasOneCase = await foldsCase(root);
  return (path) => {
    const form = isMac ? path.normalize("NFC") : path;
    // Letter by letter, because a sigma at the end of a word would become another one.
    return hasOneCase ? Array.from(form, (one) => one.toUpperCase().toLowerCase()).join("") : form;
  };
}

/** Asks the disk about a name that is there. */
async function foldsCase(root: string): Promise<boolean> {
  const inside = await readdir(root).catch(() => []); // intentionally ignored: then its own name has to tell it
  const places = [...inside.map((name) => join(root, name)), root];
  const place = places.find((one) => swapped(basename(one)) !== basename(one));
  if (place === undefined) return false;
  const [one, other] = await Promise.all([
    inodeOf(place),
    inodeOf(join(dirname(place), swapped(basename(place)))),
  ]);
  return one !== null && one === other;
}

const swapped = (name: string): string =>
  name.replace(/[a-z]/gi, (one) =>
    one === one.toUpperCase() ? one.toLowerCase() : one.toUpperCase(),
  );

const inodeOf = (place: string): Promise<string | null> =>
  lstat(place, { bigint: true }).then(
    ({ dev, ino }) => `${dev}:${ino}`,
    () => null, // intentionally ignored: a name that is not there is another name
  );

/** The path as the disk spells it, when its letters are others than these. Null: they are the same, or nobody can say. */
export async function otherSpelling(root: string, path: string): Promise<string | null> {
  // The folder tells it, because the file itself can be a link.
  const folder = await realpath(dirname(join(root, path))).catch(() => null); // intentionally ignored: then there is no file
  const names = folder === null ? [] : await readdir(folder).catch(() => []); // intentionally ignored: the same
  const wanted = basename(path).normalize("NFC");
  const keyOf = (name: string) => name.normalize("NFC").toLowerCase();
  if (folder === null || names.some((name) => name.normalize("NFC") === wanted)) return null;
  const name = names.find((one) => keyOf(one) === keyOf(wanted));
  // The folder has its real name here, so the project needs its own too: a link can stand above it.
  return name === undefined ? null : relative(await realpath(root), join(folder, name));
}
