/**
 * `$APP_HOME/config/sandbox.json`: what the commands of a run may use beside the project. The kernel reads it for each command and has the
 * last word: it opens no key, no part of the app folder and no project (docs/decisions/0002-kernel.md, "What the owner opens for commands").
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parseStrict } from "@harness/protocol";
import { UsageError } from "../errors.ts";
import { lookAt, realAt } from "../look-at.ts";
import { writePrivate } from "../private-file.ts";

/** The name of the file for `inTurn`: each change of it reads and writes it as a whole, so it is changed in a turn. */
export const SANDBOX_FILE = "config/sandbox.json";
const FILE = SANDBOX_FILE;
const MOST_BYTES = 256 << 10;
/** What a command has without a word of the person. */
export const SYSTEM_PATH: readonly string[] = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/** A command reads these without being told (`sandbox/seatbelt.rs`, `sandbox/bwrap.rs`). */
const ALWAYS_READ = ["/usr/", "/bin/", "/sbin/", "/opt/homebrew/", "/opt/local/"];

/** Members that this program does not know stay as they are, and the kernel says what it thinks of them. */
export interface SandboxFile {
  readonly tools: readonly string[];
  readonly path: readonly string[];
  readonly [other: string]: unknown;
}

export async function readSandbox(appHome: string): Promise<SandboxFile> {
  let text: string;
  try {
    text = await readFile(join(appHome, FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tools: [], path: [] };
    throw error;
  }
  const found = parseStrict(text, MOST_BYTES) as Partial<SandboxFile> | null;
  const { tools = [], path = [], ...others } = found ?? {};
  if (![tools, path].every((list) => Array.isArray(list) && list.every(isText)))
    throw new UsageError(`${FILE} cannot be read: "tools" and "path" are lists of folders`);
  return { ...others, tools, path };
}

const isText = (value: unknown): value is string => typeof value === "string";

export const writeSandbox = (appHome: string, file: SandboxFile): Promise<void> =>
  writePrivate(join(appHome, FILE), `${JSON.stringify(file, null, 2)}\n`);

/** The folders with programs for the commands, in their order. */
export const pathOf = ({ path }: SandboxFile): readonly string[] =>
  path.length === 0 ? SYSTEM_PATH : path;

/** The settings with these folders opened. The programs in a folder called `bin` are found by their name, before those of the system. */
export function withFolders(before: SandboxFile, folders: readonly Opened[]): SandboxFile {
  const path = pathOf(before);
  const found = folders.filter(({ hasPrograms }) => hasPrograms).map(({ folder }) => folder);
  const places = folders.flatMap(({ folder, needs }) => [folder, ...needs]).filter(needsOpening);
  return {
    ...before,
    tools: [...new Set([...before.tools, ...places])],
    path: [...new Set([...found.filter((folder) => !path.includes(folder)), ...path])],
  };
}

export function withoutFolders(before: SandboxFile, folders: readonly string[]): SandboxFile {
  const isLeft = (place: string) =>
    !folders.some((folder) => place === folder || place.startsWith(folder + sep));
  return { ...before, tools: before.tools.filter(isLeft), path: before.path.filter(isLeft) };
}

const needsOpening = (folder: string): boolean =>
  !ALWAYS_READ.some((place) => `${folder}/`.startsWith(place));

/** True when a command can read this folder. The kernel has the last word. */
export const isOpenFor = ({ tools }: SandboxFile, folder: string): boolean =>
  !needsOpening(folder) || tools.some((open) => `${folder}/`.startsWith(`${open}/`));

export interface Opened {
  readonly folder: string;
  readonly hasPrograms: boolean;
  /** Other folders without which its programs do not start. */
  readonly needs: readonly string[];
}

/** A folder that the person has named, with `~` and from where they stand. */
export async function openedAt(named: string, cwd: string): Promise<Opened> {
  const folder = resolve(cwd, named.replace(/^~(?=\/|$)/, homedir()));
  const found = await lookAt(folder);
  if (found === null || !found.isDirectory()) throw new UsageError(`${folder} is no folder`);
  return opened(folder);
}

async function opened(folder: string): Promise<Opened> {
  const hasPrograms = /^s?bin$/.test(basename(folder)) || basename(folder) === "shims";
  // npm and its relatives are links from `bin` into this folder beside it.
  const modules = join(dirname(folder), "lib", "node_modules");
  const isThere = hasPrograms && (await lookAt(modules))?.isDirectory() === true;
  return { folder, hasPrograms, needs: isThere ? [modules] : [] };
}

/** The folders of the `PATH` of this terminal that a command does not have yet. One inside of a project is left out: a run could write there. */
export async function foldersOfPath(
  variable: string | undefined,
  before: SandboxFile,
): Promise<Opened[]> {
  const known = new Set(pathOf(before));
  const found: Opened[] = [];
  for (const named of new Set((variable ?? "").split(delimiter))) {
    if (!isAbsolute(named) || known.has(named) || SYSTEM_PATH.includes(named)) continue;
    const real = await realAt(named);
    if (real === null || (await isInProject(real))) continue;
    found.push({ ...(await opened(named)), hasPrograms: true });
  }
  return found;
}

/** Below a folder with git, or in the packages of a project. */
export async function isInProject(folder: string): Promise<boolean> {
  if (folder.split(sep).includes(".bin")) return true;
  for (let at = folder; at !== dirname(at); at = dirname(at)) {
    // Homebrew keeps itself in git, and it is no project of the person.
    if (!needsOpening(at)) return false;
    if ((await lookAt(join(at, ".git"))) !== null) return true;
  }
  return false;
}

/** The programs of these names that the terminal finds and a command does not. */
export async function hiddenPrograms(
  names: readonly string[],
  variable: string | undefined,
  file: SandboxFile,
): Promise<string[]> {
  const has = async (folders: readonly string[], name: string) => {
    for (const folder of folders) {
      if (!isAbsolute(folder)) continue;
      if ((await lookAt(join(folder, name)))?.isFile() === true) return true;
    }
    return false;
  };
  const mine = (variable ?? "").split(delimiter);
  const hidden: string[] = [];
  for (const name of names)
    if ((await has(mine, name)) && !(await has(pathOf(file), name))) hidden.push(name);
  return hidden;
}
