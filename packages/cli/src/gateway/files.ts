/**
 * What the phone may show of the copy of a run (plan §13, function 1, R1): the names of the files whose lines are not shown, and the diff
 * without those lines. The first lines of a new file are read by the reader of the tools (`readHeadInside`), which reads only a file of the copy.
 */
import { basename } from "node:path";
import { gitIn } from "@harness/context";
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

/** In the place of the lines of such a file. */
export const notShown = (name: string): string =>
  `--- ${name} (not shown: its name says it holds a secret)`;

const WORDS = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];

/**
 * The change of the copy since a commit, with the tracked files whose names are in `leaveOut` left out by git itself (a pathspec that
 * excludes each name literally): their text is never read here. Each left out file is named in its place. The names come from git's own
 * list, so a name that git writes in quotes, or with a tab, is still a name.
 */
export async function diffWithout(
  folder: string,
  since: string,
  leaveOut: readonly string[],
): Promise<string> {
  const pathspec = ["--", ".", ...leaveOut.map((name) => `:(exclude,literal)${name}`)];
  let text: string;
  try {
    text = await gitIn(folder)(["diff", ...WORDS, since, ...pathspec]);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    return "(The change is too long to be shown. Read the files.)";
  }
  return [text, ...leaveOut.map(notShown)].filter((part) => part !== "").join("\n");
}
