/**
 * What the phone may read of the copy of a run (plan §13, function 1, R1). It has no import but Node's own, so that a test can load it in a
 * process of its own and see whether a read holds (a pipe that is opened must not keep the program waiting).
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";

/** The most bytes of a new file that are read for the diff: the first of them, and no more. */
export const MOST_BYTES = 8 * 1024;

/** A name that says it holds a secret: its lines are not shown, and the name is. A word is a name's part between signs. */
const SECRET_NAME =
  /^\.env(\..+)?$|(^|[._-])(secrets?|credentials?|passwords?|passwd|tokens?|keys?)($|[._-])|\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)/iu;

/** Whether the name of a file says that it holds a secret (`.env`, a key, a token, a password). */
export function secretNamed(name: string): boolean {
  return SECRET_NAME.test(basename(name));
}

/**
 * The first bytes of a file of the copy, when the file is one. It is reached through folders of the copy only, and only a regular file is
 * read. The open comes first, and it never waits: a pipe that has been put in the place of the file is opened without a writer and refused
 * by its kind. A link is refused by the open, and a file that is put in another place after the open is refused by its name.
 */
export function readInside(folder: string, name: string): Buffer | null {
  const place = join(folder, name);
  try {
    const home = realpathSync(folder);
    const parent = realpathSync(dirname(place));
    if (parent !== home && !parent.startsWith(`${home}${sep}`)) return null;
    const fd = openSync(
      place,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY,
    );
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile()) return null;
      const named = lstatSync(place);
      if (named.ino !== opened.ino || named.dev !== opened.dev) return null;
      const bytes = Buffer.alloc(Math.min(opened.size, MOST_BYTES));
      const got = readSync(fd, bytes, 0, bytes.length, 0);
      return bytes.subarray(0, got);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    // A name that is gone, or a link (the open refuses it), is not a file of the copy.
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null;
    throw error;
  }
}

/** The diff without the sections of the files whose names say that they hold a secret: each such section is replaced by its name. */
export function withoutSecretSections(diff: string): string {
  return diff
    .split(/^(?=diff --git )/mu)
    .map((section) => {
      const header = /^diff --git a\/(.+?) b\/(.+)$/mu.exec(section.split("\n")[0] ?? "");
      const path = header?.[2];
      if (path === undefined || !secretNamed(path)) return section;
      return `--- ${path} (not shown: its name says it holds a secret)\n`;
    })
    .join("");
}
