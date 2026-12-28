/**
 * What names the project itself in a folder that was brought into its copy, names the copy there: a link with a whole path, and the files of a
 * virtual environment of Python. Else a test in the copy would run the files of the project, and say nothing about what was changed.
 */
import { existsSync } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** What programs write there is short. A program itself is not read. */
const MOST_BYTES = 1 << 20;

export interface Folders {
  /** The project. */
  readonly from: string;
  /** Its copy. */
  readonly to: string;
}

/** Where a link leads in the copy when it leads into the project by a whole path, or null. */
export const movedLink = ({ from, to }: Folders, target: string): string | null =>
  isAbsolute(target) && (target === from || target.startsWith(from + sep))
    ? join(to, relative(from, target))
    : null;

/** Whether this file can name the place where its virtual environment lies: how it was made, what it starts, and where a package of the project is. */
export function canName(file: string): boolean {
  if (/(?:^|\/)pyvenv\.cfg$/u.test(file)) return true;
  if (/\/site-packages\/(?:[^/]+\.(?:pth|egg-link)|__editable__[^/]*\.py)$/u.test(file))
    return true;
  const folder = dirname(file);
  return folder.endsWith("/bin") && existsSync(join(dirname(folder), "pyvenv.cfg"));
}

/** Writes the copy in the place of the project into a file that was brought. One that the commit has is not touched. */
export async function moveNames({ from, to }: Folders, path: string): Promise<void> {
  const [one, other] = [join(from, path), join(to, path)];
  const seen = await Promise.all([lstat(one), lstat(other)]);
  if (!seen.every((file) => file.isFile() && file.size <= MOST_BYTES)) return;
  const [bytes, there] = await Promise.all([readFile(one), readFile(other)]);
  if (!bytes.equals(there) || bytes.includes(0)) return;
  const text = bytes.toString("utf8");
  const literal = from.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  // `/work/shop` is not named by `/work/shop-two`.
  const named = new RegExp(`${literal}(?=[/'"\\r\\n:;)\\]]|$)`, "gu");
  const moved = text.replace(named, () => to);
  if (moved !== text) await writeFile(other, moved);
}
