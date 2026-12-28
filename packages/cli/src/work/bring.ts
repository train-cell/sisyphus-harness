/**
 * What a copy of a project gets although git does not know it (f-more-2 §2): `node_modules`, `.venv` and the like. A copy is made from a commit,
 * a run has no network, and so a test that needs such a folder could never run there. The owner names them once for each project, in
 * `$APP_HOME/config/copies.json` and never in the project, because that one can be written by a stranger. The bytes are shared as long as nobody
 * changes them, where the disk can do that; what a run changes in its copy changes nothing in the project.
 */
import { constants, type Stats } from "node:fs";
import { cp, lstat, mkdir, readFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { gitIn } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import type { Filler } from "@harness/orchestrator";
import { BRAND } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { Interrupted, UsageError } from "../errors.ts";
import { ownSettings, writePrivate } from "../private-file.ts";
import { type Copy, copyFor, dropFilled, GIT_LIMIT_MS } from "./copy.ts";
import type { FoundProject } from "./project.ts";
import { copyCommand } from "./ready-file.ts";

export const COPIES_FILE = "config/copies.json";
const MOST_BYTES = 1 << 20;
const MOST_PATHS = 50;

type Env = Readonly<Record<string, string | undefined>>;

/** From the folder of a project to the names that its copies get. */
export type Copies = Readonly<Record<string, readonly string[]>>;

export async function readCopies(appHome: string): Promise<Copies> {
  const found = (await ownSettings(appHome, COPIES_FILE, MOST_BYTES)) ?? {};
  for (const [root, names] of Object.entries(found)) {
    if (!Array.isArray(names) || !names.every((name) => typeof name === "string"))
      throw new UsageError(`${COPIES_FILE} cannot be read: "${root}" has no list of names`);
    for (const name of names) nameIn(name);
  }
  return found as Copies;
}

/** A place inside of the project, as git writes it. */
export function nameIn(typed: string): string {
  const name = posix.normalize(typed.trim()).replace(/\/+$/u, "");
  const parts = name.split("/");
  if (name === "" || name === "." || posix.isAbsolute(name) || parts.includes(".."))
    throw new UsageError(`"${typed}" is no place inside of the project`);
  if (parts.some((part) => part.toLowerCase() === ".git"))
    throw new UsageError("what git keeps of a project is never copied by hand");
  if (isPrivateFile(name))
    throw new UsageError(
      `"${typed}" has the name of a file with keys, and a copy gets none. A command of a run could not read it either`,
    );
  return name;
}

export async function setCopies(
  appHome: string,
  root: string,
  names: readonly string[],
): Promise<void> {
  if (names.length > MOST_PATHS)
    throw new UsageError(`a project has at most ${MOST_PATHS} such names`);
  const { [root]: _, ...others } = await readCopies(appHome);
  const next = names.length === 0 ? others : { ...others, [root]: [...names] };
  await writePrivate(join(appHome, COPIES_FILE), `${JSON.stringify(next, null, 2)}\n`);
}

/** Whether git leaves this out. Whatever it does not leave out is in the commit, or a change that nobody should lose sight of. */
async function isIgnored(root: string, place: string): Promise<boolean> {
  try {
    await gitIn(root)(["check-ignore", "--quiet", "--", place]);
    return true;
  } catch {
    // intentionally ignored: git says no with an exit code, and a git that cannot answer brings nothing
    return false;
  }
}

/** What git leaves out in a project, a whole folder as one name. */
async function leftOutIn(root: string): Promise<readonly string[]> {
  const words = ["--others", "--ignored", "--exclude-standard", "--directory", "-z"];
  const said = await gitIn(root, { timeout: GIT_LIMIT_MS })(["ls-files", ...words]);
  return said.split("\0").flatMap((one) => (one === "" ? [] : [one.replace(/\/$/u, "")]));
}

export interface Places {
  readonly places: readonly string[];
  /** Why there is none for a name. */
  readonly missing: Readonly<Record<string, string>>;
}

/** Where these names lie in the project. One without a slash is meant everywhere, as in `.gitignore`: each package can have its `node_modules`. */
export async function placesOf(root: string, names: readonly string[]): Promise<Places> {
  const found = new Set<string>();
  const missing: Record<string, string> = {};
  const all = names.some((name) => !name.includes("/")) ? await leftOutIn(root) : [];
  for (const name of names) {
    const at = name.includes("/")
      ? [name]
      : [name, ...all.filter((one) => posix.basename(one) === name)];
    const why = await Promise.all(at.map((place) => whyNot(root, place)));
    const good = at.filter((_, index) => why[index] === null);
    for (const place of good) found.add(place);
    if (good.length === 0) missing[name] = why[0] ?? "it is not there";
  }
  return { places: [...found], missing };
}

/** What stands in the way of bringing it, or null. */
async function whyNot(root: string, place: string): Promise<string | null> {
  const seen = await lstat(join(root, place)).catch(() => null); // intentionally ignored: null says that it is not there
  if (seen === null) return "it is not there";
  if (!seen.isDirectory() && !seen.isFile()) return "it is a link or no file";
  return (await isIgnored(root, place)) ? null : "git does not leave it out";
}

/** Brings these places from one folder into another one. It says what could not come, and nobody waits in vain: the work goes on without it. */
export async function bringInto(
  from: string,
  to: string,
  places: readonly string[],
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const notes: string[] = [];
  for (const place of places) {
    try {
      await mkdir(dirname(join(to, place)), { recursive: true });
      await cp(join(from, place), join(to, place), {
        // What the commit has of it counts more.
        ...{ recursive: true, force: false },
        // A link stays as it is: one that is relative leads into the copy, and one that is not leads where a run may not write.
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter: async (one) => {
          signal?.throwIfAborted();
          const { isFile, isDirectory, isLink } = kindOf(await lstat(one));
          return isFile || isDirectory || isLink;
        },
      });
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(`the copy does not have all of ${place}: ${messageOf(error)}`);
    }
  }
  return notes;
}

/** The socket of a program that still works is nothing that can be copied. */
const kindOf = (seen: Stats) => ({
  isFile: seen.isFile(),
  isDirectory: seen.isDirectory(),
  isLink: seen.isSymbolicLink(),
});

export interface Filled {
  readonly places: readonly string[];
  readonly notes: readonly string[];
}

/** Fills a copy with what the owner has named for the project. */
export async function fill(
  appHome: string,
  root: string,
  folder: string,
  signal?: AbortSignal,
): Promise<Filled> {
  const names = (await readCopies(appHome))[root] ?? [];
  if (names.length === 0) return { places: [], notes: [] };
  const { places, missing } = await placesOf(root, names);
  const notes = Object.entries(missing).map(
    ([name, why]) => `the copy does not have ${name}: ${why}`,
  );
  return { places, notes: [...notes, ...(await bringInto(root, folder, places, signal))] };
}

/** Those of the names that git ignores in a copy which somebody has made or changed there. A folder that was brought is no work. */
export async function madeIn(
  root: string,
  folder: string,
  places: readonly string[],
  ignored: readonly string[],
): Promise<readonly string[]> {
  const isIn = (name: string, place: string) => name === place || name.startsWith(`${place}/`);
  const isWork = async (name: string): Promise<boolean> => {
    const place = places.find((one) => isIn(name, one));
    if (place === undefined) return true;
    if (place !== name || !(await lstat(join(root, name))).isFile()) return false;
    const [one, other] = await Promise.all([root, folder].map((at) => readFile(join(at, name))));
    return one === undefined || other === undefined || !one.equals(other);
  };
  const made: string[] = [];
  for (const name of ignored) {
    const plain = name.replace(/\/$/u, "");
    // A folder in which only something of it was brought: git names it whole, and what is in it says whose work it is.
    if (plain !== name && places.some((place) => place.startsWith(name))) {
      const words = ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", name];
      const inside = (await gitIn(folder)(words)).split("\0").filter((one) => one !== "");
      const work = await Promise.all(inside.map(isWork));
      if (work.includes(true)) made.push(name);
    } else if (await isWork(plain)) made.push(name);
  }
  return made;
}

/**
 * A copy with everything that the owner has named for it. `beside` is the project itself, also when the new copy begins with the commit of
 * another copy. The settings are read first, so a file that is wrong leaves no copy behind, and neither does a person who does not wait.
 */
export async function fullCopy(
  {
    appHome,
    env,
    signal,
  }: { readonly appHome: string; readonly env: Env; readonly signal?: AbortSignal },
  original: FoundProject,
  name: string,
  beside = original.ref.root,
): Promise<{ readonly copy: Copy; readonly notes: readonly string[] }> {
  const names = (await readCopies(appHome))[beside] ?? [];
  // A command for each new copy is the way that the person has chosen, so no other one is proposed.
  const hasCommand = (await copyCommand(appHome, beside, env)) !== null;
  const copy = await copyFor(original, name, env, beside);
  try {
    const { notes } = await fill(appHome, beside, copy.folder, signal);
    const missing = (hasCommand ? [] : await missingIn(beside, names)).map(
      (one) =>
        `the copy has no ${one}. To have it there from now on: ${BRAND.command} copies ${one}`,
    );
    return { copy, notes: [...notes, ...missing] };
  } catch (error) {
    await dropFilled(original.ref.root, copy);
    if (signal?.aborted === true) throw new Interrupted("nothing was begun");
    throw error;
  }
}

/** A copy that the command of the person has made ready, and what is in it although no commit has it. */
export interface Ready {
  readonly folder: string;
  readonly places: readonly string[];
}

/** Null for a project without such a command. */
export async function readyIn(
  appHome: string,
  root: string,
  folder: string,
  env: Env,
): Promise<Ready | null> {
  if ((await copyCommand(appHome, root, env)) === null) return null;
  return { folder, places: await leftOutIn(folder) };
}

/**
 * The same for the copies in which the parts of one task work. The command of the person has run once, in the copy where the parts come
 * together, and what it has made there is brought from there: nobody is asked about it for each part.
 */
export function fillerFor(
  appHome: string,
  root: string,
  note: (text: string) => void,
  ready: Ready | null = null,
): Filler {
  if (ready !== null)
    return {
      into: async (folder, signal) => {
        for (const text of await bringInto(ready.folder, folder, ready.places, signal)) note(text);
      },
      made: (folder, ignored) => madeIn(ready.folder, folder, ready.places, ignored),
    };
  return {
    into: async (folder, signal) => {
      const { notes } = await fill(appHome, root, folder, signal);
      for (const text of notes) note(text);
    },
    made: async (folder, ignored) => {
      const names = (await readCopies(appHome))[root] ?? [];
      if (names.length === 0) return ignored;
      return madeIn(root, folder, (await placesOf(root, names)).places, ignored);
    },
  };
}

/** Folders in which tools keep what a project needs. Without them its tests do not run. */
const KNOWN = ["node_modules", ".venv", "venv", "vendor"];

/** Those that this project has, that git leaves out, and that nobody has named. */
export async function missingIn(root: string, names: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const name of KNOWN)
    if (!names.includes(name) && (await whyNot(root, name)) === null) found.push(name);
  return found;
}
