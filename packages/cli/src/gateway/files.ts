/**
 * What the phone may show of the copy of a run (plan §13, function 1, R1): the names of the files whose lines are not shown, and the diff
 * without those lines. The first lines of a new file are read by the reader of the tools (`readHeadInside`), which reads only a file of the copy.
 */
import { basename } from "node:path";
import { isPrivateFile } from "@harness/importers";

/** The most bytes of a new file that are read for the diff: the first of them, and no more. */
export const MOST_BYTES = 8 * 1024;

/** A name that says it holds a secret, beside the names that `isPrivateFile` holds: a word between signs, a key, a `.env`. */
const SECRET_WORDS =
  /^\.env(\..+)?$|(^|[._-])(secrets?|credentials?|keys?)($|[._-])|\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)/iu;

/** Whether the name of a file says that it holds a secret (`.env`, a key, a token, a password). */
export function secretNamed(name: string): boolean {
  return isPrivateFile(name) || SECRET_WORDS.test(basename(name));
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
