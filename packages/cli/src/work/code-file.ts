/**
 * `config/code.json`, which names the language servers of the person. The kernel reads it when a server is to start, and a wrong file counts as none:
 * the problems after an edit were simply missing, and nobody was told why. Here it is looked at before that, by the same rules, and nothing starts.
 */
import { isUtf8 } from "node:buffer";
import type { Stats } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CodeFileWhy } from "@harness/bff/wire";
import { BRAND, type JsonValue, parseStrict } from "@harness/protocol";
import type { Language } from "../history/language.ts";

export const CODE_FILE = "config/code.json";
/** The kernel reads no longer settings file. */
const LONGEST_BYTES = 64 * 1024;

export interface CodeFileProblem {
  /** Whether the file itself is wrong, or a folder above it. */
  readonly of: "file" | "folder";
  readonly why: CodeFileWhy;
}

const WHOSE = { app_folder: "the app folder", config_folder: "its folder config", file: "it" };
const ofServer = (server: number | null): string => (server === null ? "" : ` of server ${server}`);
/** The reason in English. The page of the diagnosis has it in its own language. */
export function codeFileWhyText(why: CodeFileWhy): string {
  switch (why.kind) {
    case "config_link":
      return "its folder config is a link";
    case "link":
      return "it is a link";
    case "folder":
      return "it is a folder";
    case "no_file":
      return "it is no file";
    case "closed":
      return "this program may not read it";
    case "no_utf8":
      return "it is not written in UTF-8";
    case "no_json":
      return "it is no JSON, or it has a name twice";
    case "foreign":
      return `${WHOSE[why.whose]} belongs to somebody else`;
    case "others_change":
      return `others can change ${WHOSE[why.whose]}`;
    case "too_long":
      return `it is too long, at most ${why.kib} KiB count`;
    case "no_object":
      return `the text${ofServer(why.server)} is no object`;
    case "unknown_word":
      return `it has a word${ofServer(why.server)} that nobody knows: ${JSON.stringify(why.word)}`;
    case "wrong_word":
      return `"${why.word}"${ofServer(why.server)} is ${{ ...FILE, ...SERVER }[why.word]?.is}`;
  }
}

/** What is wrong with it, or null: also when there is none. */
export async function codeFileProblem(appHome: string): Promise<CodeFileProblem | null> {
  const place = join(appHome, CODE_FILE);
  const found = await lstat(place).catch(() => null); // intentionally ignored: without the file nobody has named a server
  if (found === null) return null;
  // The file is there, so both folders are. The app folder may be reached through a link, and `config` may not.
  const [home, config] = await Promise.all([stat(appHome), lstat(dirname(place))]);
  const above =
    foreignProblem(home, "app_folder") ??
    (config.isSymbolicLink() ? ({ kind: "config_link" } as const) : null) ??
    foreignProblem(config, "config_folder");
  if (above !== null) return { of: "folder", why: above };
  const why = await fileProblem(place, found);
  return why === null ? null : { of: "file", why };
}

const foreignProblem = ({ uid, mode }: Stats, whose: keyof typeof WHOSE): CodeFileWhy | null => {
  if (uid !== process.getuid?.()) return { kind: "foreign", whose };
  return (mode & 0o022) === 0 ? null : { kind: "others_change", whose };
};

async function fileProblem(place: string, found: Stats): Promise<CodeFileWhy | null> {
  if (found.isSymbolicLink()) return { kind: "link" };
  if (!found.isFile()) return { kind: found.isDirectory() ? "folder" : "no_file" };
  const foreign = foreignProblem(found, "file");
  if (foreign !== null) return foreign;
  if (found.size > LONGEST_BYTES) return { kind: "too_long", kib: LONGEST_BYTES / 1024 };
  // intentionally ignored: what is there and cannot be opened is closed for this program
  const bytes = await readFile(place).catch(() => null);
  if (bytes === null) return { kind: "closed" };
  if (!isUtf8(bytes)) return { kind: "no_utf8" };
  try {
    return shapeProblem(parseStrict(bytes.toString("utf8")));
  } catch {
    // intentionally ignored: that it cannot be read is the finding
    return { kind: "no_json" };
  }
}

type Fits = (value: JsonValue) => boolean;
const isText: Fits = (value) => typeof value === "string";
const isTexts: Fits = (value) => Array.isArray(value) && value.every(isText);
const isNamed = (value: JsonValue): value is { [name: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** Null is none, as for the kernel. */
const isCount: Fits = (value) =>
  value === null || (Number.isSafeInteger(value) && Number(value) >= 0);

interface Word {
  readonly fits: Fits;
  readonly is: string;
  readonly mayMiss?: true;
}
const FILE: Readonly<Record<string, Word>> = {
  trusted: { fits: isTexts, is: "a list of folders" },
  servers: { fits: Array.isArray, is: "a list of servers", mayMiss: true },
};
const SERVER: Readonly<Record<string, Word>> = {
  language: { fits: isText, is: "the name of a language" },
  argv: { fits: isTexts, is: "a list of the words of its command" },
  tools: { fits: isTexts, is: "a list of folders", mayMiss: true },
  environment: {
    fits: (value) => isNamed(value) && Object.values(value).every(isText),
    is: "names with a text for each",
    mayMiss: true,
  },
  idle_seconds: { fits: isCount, is: "a whole number of seconds", mayMiss: true },
};

function shapeProblem(value: JsonValue): CodeFileWhy | null {
  const why = memberProblem(value, FILE, null);
  if (why !== null || !isNamed(value) || !Array.isArray(value.servers)) return why;
  const wrong = value.servers.map((one, at) => memberProblem(one, SERVER, at + 1));
  return wrong.find((one) => one !== null) ?? null;
}

function memberProblem(
  value: JsonValue,
  words: Readonly<Record<string, Word>>,
  server: number | null,
): CodeFileWhy | null {
  if (!isNamed(value)) return { kind: "no_object", server };
  const odd = Object.keys(value).find((name) => !Object.hasOwn(words, name));
  if (odd !== undefined) return { kind: "unknown_word", word: odd.slice(0, 60), server };
  for (const [word, { fits, mayMiss }] of Object.entries(words)) {
    const own = value[word];
    if (own === undefined ? mayMiss !== true : !fits(own))
      return { kind: "wrong_word", word, server };
  }
  return null;
}

const doctor = `${BRAND.command} doctor`;
export const codeFileWords = {
  en: (why: string) =>
    `${CODE_FILE} does not count: ${why}. So no language server looks at the changes, and problems after an edit are not told. ${doctor} looks at it again`,
  el: (why: string) =>
    `Το ${CODE_FILE} δεν μετράει: ${why}. Γι' αυτό κανένας διακομιστής γλώσσας δεν κοιτά τις αλλαγές, και τα προβλήματα μετά από μια αλλαγή δεν λέγονται. Το ${doctor} το κοιτά ξανά`,
} as const satisfies Record<Language, (why: string) => string>;
