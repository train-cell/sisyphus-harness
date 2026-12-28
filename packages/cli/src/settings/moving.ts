/**
 * What a person has set up, as one file for another computer of theirs (f-more-2 §4). Only what a person has written goes in: no key, no yes that
 * was given here, no work of a run and nothing that the kernel keeps. The file is read as if a stranger had written it: a place that no export
 * has refuses it whole, and what gives a right or leads somewhere stands apart, so that it is shown and asked about by itself.
 */
import type { Dirent } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, sep } from "node:path";
import { isPrivateFile, withoutCredentials } from "@harness/importers";
import { parseStrict } from "@harness/protocol";
import { codeOf, messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { realAt } from "../look-at.ts";
import { mustBeOwn } from "../private-file.ts";
import { count } from "../show/look.ts";

const FORMAT = "harness-config";
const VERSION = 1;
const MOST_FILES = 5_000;
const MOST_BYTES = 32 << 20;
/** The file itself, in which a sign takes up to six letters. */
export const MOST_FILE_BYTES = 64 << 20;
const MOST_IN_ONE = 1 << 20;
const MOST_LETTERS = 300;

/** Words for the model and the look of the interface. They give no right: the rules, the sandbox and the questions are the same with them. */
const FOLDERS = [
  "commands",
  "config/styles",
  "config/themes",
  "instructions",
  "memory",
  "profiles",
  "skills",
];
const WORDS = [
  "SOUL.md",
  "config/aliases.json",
  "config/chosen-styles/standard",
  "config/terminal.json",
];
/** What allows something, names an address or starts a program. */
const RIGHTS = [
  ...[
    "browser",
    "code",
    "copies",
    "formatters",
    "limits",
    "line",
    "mcp",
    "models",
    "network",
    "places",
    "router",
  ],
  ...["sandbox", "search", "telemetry", "voice", "worktrees"],
]
  .map((name) => `config/${name}.json`)
  .concat("config/rules.toml");
/**
 * A program or a rule of the person: it works only after a yes to exactly its text, and that yes stays here. A helper of the person works at once and
 * can name a model on another computer, so it is read before it comes in.
 */
const RIGHT_FOLDERS = ["hooks", "rules", "config/agents"];

export interface Packed {
  readonly path: string;
  readonly text: string;
  /** The file is a program that the person may start. */
  readonly runs?: true;
}

export interface LeftOut {
  readonly path: string;
  readonly why: string;
}

/** Whose home it is stands in no file. Where it stood in a setting, there is this. */
const HOME_MARK = "{{home}}";

export const givesRight = (path: string): boolean =>
  RIGHTS.includes(path) || RIGHT_FOLDERS.some((folder) => path.startsWith(`${folder}/`));

/** The place of a file as an export writes it, or why it is none. */
function whyNotPlace(path: string): string | null {
  if (path.length > MOST_LETTERS || /\p{C}/u.test(path))
    return "it is too long or has hidden signs";
  if (path !== posix.normalize(path) || posix.isAbsolute(path) || path.split("/").includes(".."))
    return "it leads out of its folder";
  if (isPrivateFile(path)) return "it has the name of a file with keys";
  const isKnown =
    WORDS.includes(path) ||
    RIGHTS.includes(path) ||
    [...FOLDERS, ...RIGHT_FOLDERS].some(
      (folder) => path.startsWith(`${folder}/`) && !path.endsWith("/"),
    );
  return isKnown ? null : "no export has such a place";
}

/** Without a slash at its end, so the whole disk is an empty name. */
const homeOf = (env: Readonly<Record<string, string | undefined>>): string =>
  (env.HOME || homedir()).replace(/\/+$/u, "");

/** The home folder of the person in a setting, as a folder of its own and not as the beginning of a longer name. The whole disk is none. */
const homeIn = (home: string): RegExp =>
  home === ""
    ? /(?!)/gu
    : new RegExp(`${home.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?=[/"'\\s]|$)`, "gu");

const tooMuch = (): UsageError =>
  new UsageError(
    `there is more than ${count(MOST_FILES, "file")} or ${MOST_BYTES >> 20} MiB: copy the folders memory and skills by yourself`,
  );

export async function pack(
  appHome: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly files: readonly Packed[]; readonly leftOut: readonly LeftOut[] }> {
  const files: Packed[] = [];
  const leftOut: LeftOut[] = [];
  const places: string[] = [...WORDS, ...RIGHTS];
  for (const folder of [...FOLDERS, ...RIGHT_FOLDERS])
    places.push(...(await within(appHome, folder)));
  let bytes = 0;
  for (const path of places.sort()) {
    const found = await textAt(appHome, path);
    if (found === null) continue;
    if (typeof found === "string") {
      leftOut.push({ path, why: found });
      continue;
    }
    bytes += found.text.length;
    if (files.length >= MOST_FILES || bytes > MOST_BYTES) throw tooMuch();
    const isSetting = path.startsWith("config/");
    const text = isSetting ? found.text.replace(homeIn(homeOf(env)), HOME_MARK) : found.text;
    files.push({ path, text, ...(found.runs ? { runs: true as const } : {}) });
  }
  return { files, leftOut };
}

/** Every name in a folder and below it. A link is one name and never followed. */
async function within(appHome: string, folder: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(join(appHome, folder), { withFileTypes: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return [];
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await within(appHome, path)));
    else found.push(path);
  }
  return found;
}

/** The text of a file, why it stays here, or null when there is none. */
async function textAt(
  appHome: string,
  path: string,
): Promise<{ readonly text: string; readonly runs: boolean } | string | null> {
  const place = join(appHome, path);
  let seen: Awaited<ReturnType<typeof lstat>>;
  try {
    seen = await lstat(place);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null;
    throw error;
  }
  if (seen.isSymbolicLink()) return "it is a link";
  if (!seen.isFile()) return "it is no file";
  if (/(?:^|\/)private\//u.test(path)) return "it lies in a folder with the name private";
  const why = whyNotPlace(path);
  if (why !== null) return why;
  if (seen.size > MOST_IN_ONE) return `it is longer than ${MOST_IN_ONE >> 20} MiB`;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(place));
  } catch (error) {
    if (error instanceof TypeError) return "it is no text";
    return messageOf(error);
  }
  if (text.includes("\0")) return "it is no text";
  const [line] = withoutCredentials(text).lines;
  if (line !== undefined) return `something in it looks like a key, at line ${line}`;
  return { text, runs: (Number(seen.mode) & 0o100) !== 0 };
}

/** The text of the file. A letter can be longer in it than it is on the disk, and what no import would read is not written. */
export function fileOf(files: readonly Packed[], day: string): string {
  const text = `${JSON.stringify({ format: FORMAT, version: VERSION, day, files }, null, 1)}\n`;
  if (Buffer.byteLength(text) > MOST_FILE_BYTES) throw tooMuch();
  return text;
}

/** What stands in such a file. One place that is wrong refuses all of it: whoever has written that has not used an export. */
export function filesIn(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
): readonly Packed[] {
  const wrong = (why: string) => new UsageError(`this is no file of \`config export\`: ${why}`);
  let value: unknown;
  try {
    value = parseStrict(text, MOST_FILE_BYTES);
  } catch (error) {
    throw wrong(messageOf(error));
  }
  const { format, version, files } = (value ?? {}) as Readonly<Record<string, unknown>>;
  if (format !== FORMAT || !Array.isArray(files)) throw wrong("it has another form");
  if (version !== VERSION)
    throw wrong(`it has the version ${JSON.stringify(version)}, and this program knows ${VERSION}`);
  if (files.length > MOST_FILES) throw wrong(`it has more than ${count(MOST_FILES, "file")}`);
  const seen = new Set<string>();
  return files.map((one: Readonly<Record<string, unknown>> | null) => {
    const { path, text: words, runs } = one ?? {};
    if (typeof path !== "string" || typeof words !== "string")
      throw wrong("a file in it has no place or no text");
    const why = whyNotPlace(path);
    if (why !== null) throw wrong(`${JSON.stringify(path.slice(0, MOST_LETTERS))}: ${why}`);
    // The disk of a Mac takes both for one file, and the second would come over the first.
    const folded = path.normalize("NFC").toLowerCase();
    if (seen.has(folded)) throw wrong(`${JSON.stringify(path)} stands in it twice`);
    seen.add(folded);
    const isSetting = path.startsWith("config/");
    return {
      path,
      text: isSetting ? words.replaceAll(HOME_MARK, () => homeOf(env)) : words,
      ...(runs === true ? { runs: true as const } : {}),
    };
  });
}

export interface Sorted {
  readonly fresh: readonly Packed[];
  readonly same: readonly string[];
  /** Here is another text. It stays. */
  readonly different: readonly string[];
}

export async function sorted(appHome: string, files: readonly Packed[]): Promise<Sorted> {
  const fresh: Packed[] = [];
  const same: string[] = [];
  const different: string[] = [];
  for (const one of files) {
    const place = join(appHome, one.path);
    const now = await lstat(place).catch(() => null); // intentionally ignored: null says that nothing is there
    if (now === null) fresh.push(one);
    else if (now.isFile() && (await readFile(place, "utf8")) === one.text) same.push(one.path);
    else different.push(one.path);
  }
  return { fresh, same, different };
}

/** Writes files that are not there yet, each as a whole. It says which ones could not be written, and why. */
export async function unpack(
  appHome: string,
  files: readonly Packed[],
): Promise<readonly LeftOut[]> {
  const failed: LeftOut[] = [];
  const root = (await realAt(appHome)) ?? appHome;
  for (const { path, text, runs } of files) {
    const place = join(root, path);
    try {
      await folderFor(root, dirname(place));
      const handle = await open(place, "wx", runs === true ? 0o700 : 0o600);
      try {
        await handle.writeFile(text);
      } catch (error) {
        await rm(place, { force: true });
        throw error;
      } finally {
        await handle.close();
      }
    } catch (error) {
      failed.push({ path, why: messageOf(error) });
    }
  }
  return failed;
}

/** Makes the folder, and looks first at what is there of it: a link in between would lead the text to another place. */
async function folderFor(root: string, folder: string): Promise<void> {
  let there = folder;
  let real = await realAt(there);
  while (real === null) {
    there = dirname(there);
    real = await realAt(there);
  }
  if (real !== there && !real.startsWith(root + sep))
    throw new Error("its folder is a link that leads out of the folder of the program");
  await mustBeOwn(real, "others can change its folder");
  await mkdir(folder, { recursive: true, mode: 0o700 });
}
