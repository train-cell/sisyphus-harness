/**
 * What a copy of a project gets although git does not know it (f-more-2 §2): `node_modules`, `.venv` and the like. A copy is made from a commit,
 * a run has no network, and so a test that needs such a folder could never run there. The owner names them once for each project, in
 * `$APP_HOME/config/copies.json` and never in the project, because that one can be written by a stranger. The bytes are shared as long as nobody
 * changes them, where the disk can do that; what a run changes in its copy changes nothing in the project.
 */
import { lstat, mkdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { gitIn } from "@harness/context";
import type { Filler } from "@harness/orchestrator";
import { BRAND } from "@harness/protocol";
import { codeOf, messageOf } from "../cause.ts";
import { Interrupted } from "../errors.ts";
import { count } from "../show/look.ts";
import { bringTree } from "./bring-tree.ts";
import { type Copy, copyFor, dropFilled, GIT_LIMIT_MS } from "./copy.ts";
import { type Env, readCopies } from "./copy-names.ts";
import type { FoundProject } from "./project.ts";
import { copyCommand } from "./ready-file.ts";

const MOST_NAMED = 3;

const KNOWN_TO_GIT = "git does not leave it out";
/** So many places are one question. */
const AT_ONCE = 200;

/**
 * Those of the places that git does not leave out in this folder, and why. Whatever it does not leave out is in the commit, or a change that nobody
 * should lose sight of. A folder that is not there yet needs a slash at its end.
 */
async function knownToGit(
  root: string,
  places: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const known = new Map<string, string>();
  const ask = async (some: readonly string[]): Promise<void> => {
    try {
      const said = new Set((await gitIn(root)(["check-ignore", "--", ...some])).split("\n"));
      if (some.length === 1) return;
      const others = some.filter((place) => !said.has(place));
      // Git writes a strange name with quotes. Alone it needs no reading.
      if ([...said].some((one) => one.startsWith('"'))) for (const one of others) await ask([one]);
      else for (const one of others) known.set(one, KNOWN_TO_GIT);
    } catch (error) {
      const { code, stderr } = error as { code?: unknown; stderr?: unknown };
      // With 1 git says no to all of them. Everything else is no answer, for example because a link of the commit stands above one place.
      const why = code === 1 ? KNOWN_TO_GIT : String(stderr ?? messageOf(error)).trim();
      if (code !== 1 && some.length > 1) for (const one of some) await ask([one]);
      else for (const place of some) known.set(place, why);
    }
  };
  for (let at = 0; at < places.length; at += AT_ONCE) await ask(places.slice(at, at + AT_ONCE));
  return known;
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
  const all = new Set(names.some((name) => !name.includes("/")) ? await leftOutIn(root) : []);
  for (const name of names) {
    const at = name.includes("/")
      ? [name]
      : [name, ...[...all].filter((one) => posix.basename(one) === name)];
    const why = await Promise.all(at.map((place) => whyNot(root, place, all.has(place))));
    const good = at.filter((_, index) => why[index] === null);
    for (const place of good) found.add(place);
    if (good.length === 0) missing[name] = why[0] ?? "it is not there";
  }
  return { places: [...found], missing };
}

/** What stands in the way of bringing it, or null. */
async function whyNot(root: string, place: string, isLeftOut = false): Promise<string | null> {
  const seen = await lstat(join(root, place)).catch(() => null); // intentionally ignored: null says that it is not there
  if (seen === null) return "it is not there";
  if (!seen.isDirectory() && !seen.isFile()) return "it is a link or no file";
  return isLeftOut ? null : ((await knownToGit(root, [place])).get(place) ?? null);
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
      await folderFor(to, place);
      const { keys, failed } = await bringTree({ from, to }, place, signal);
      if (keys.length > 0)
        notes.push(
          `the copy does not have ${count(keys.length, "file")} of ${place} with the names of keys: ${some(keys)}`,
        );
      if (failed.length > 0) notes.push(`the copy does not have all of ${place}: ${some(failed)}`);
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(`the copy does not have all of ${place}: ${messageOf(error)}`);
    }
  }
  return notes;
}

/** Makes the folders above a place. Where the commit of the copy has a link instead, somebody would write through it to anywhere. */
async function folderFor(to: string, place: string): Promise<void> {
  const parts = place.split("/").slice(0, -1);
  for (const [index] of parts.entries()) {
    const above = parts.slice(0, index + 1).join("/");
    const seen = await lstat(join(to, above)).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") return null;
      throw error;
    });
    if (seen === null) await mkdir(join(to, above));
    else if (!seen.isDirectory()) throw new Error(`${above} is no folder there`);
  }
}

const some = (texts: readonly string[]): string => {
  const more = texts.length - MOST_NAMED;
  const first = [...texts].sort().slice(0, MOST_NAMED).join(", ");
  return more > 0 ? `${first} and ${more} more` : first;
};

/** Fills a copy with what the owner has named for the project. */
async function fill(
  root: string,
  names: readonly string[],
  folder: string,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  if (names.length === 0) return [];
  const found = await placesOf(root, names);
  const missing = { ...found.missing };
  const isFolder = async (place: string) => (await lstat(join(root, place))).isDirectory();
  const asked = await Promise.all(
    found.places.map(async (place) => ((await isFolder(place)) ? `${place}/` : place)),
  );
  // Another commit, or a `.gitignore` that is in none: git would take everything in it for the work of whoever works in the copy.
  const known = await knownToGit(folder, asked);
  for (const [place, why] of known)
    missing[place.replace(/\/$/u, "")] =
      why === KNOWN_TO_GIT
        ? `${why} there. Is the .gitignore that leaves it out in a commit?`
        : why;
  const places = found.places.filter((_, index) => !known.has(asked[index] ?? ""));
  const notes = Object.entries(missing).map(
    ([name, why]) => `the copy does not have ${name}: ${why}`,
  );
  return [...notes, ...(await bringInto(root, folder, places, signal))];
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
    if (place !== name) return false;
    const [one, other] = [join(root, name), join(folder, name)];
    const [was, is] = await Promise.all([lstat(one), lstat(other)]);
    if (!was.isFile()) return false;
    // Whatever somebody has put in its place is looked at and not read: a link can lead to anything.
    if (!is.isFile() || is.size !== was.size) return true;
    return !(await readFile(one)).equals(await readFile(other));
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
    tell,
  }: {
    readonly appHome: string;
    readonly env: Env;
    readonly signal?: AbortSignal;
    /** Somebody waits, and a large folder takes its time. */
    readonly tell?: (text: string) => void;
  },
  original: FoundProject,
  name: string,
  beside = original.ref.root,
): Promise<{ readonly copy: Copy; readonly notes: readonly string[] }> {
  const { names } = await readCopies(appHome, beside, env);
  // A command for each new copy is the way that the person has chosen, so no other one is proposed.
  const hasCommand = (await copyCommand(appHome, beside, env)) !== null;
  const copy = await copyFor(original, name, env, beside);
  try {
    if (names.length > 0) tell?.(`bringing ${names.join(", ")}, which can take a while`);
    const notes = await fill(beside, names, copy.folder, signal);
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

interface ForParts {
  readonly appHome: string;
  readonly env: Env;
  readonly note: (text: string) => void;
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
  { appHome, env, note }: ForParts,
  root: string,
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
      const { names } = await readCopies(appHome, root, env);
      for (const text of await fill(root, names, folder, signal)) note(text);
    },
    made: async (folder, ignored) => {
      const { names } = await readCopies(appHome, root, env);
      if (names.length === 0) return ignored;
      return madeIn(root, folder, (await placesOf(root, names)).places, ignored);
    },
  };
}

/** Folders in which tools keep what a project needs. Without them its tests do not run. */
export const TOOL_FOLDERS: readonly string[] = ["node_modules", ".venv", "venv", "vendor"];

/** Those that this project has, that git leaves out, and that nobody has named. */
export async function missingIn(root: string, names: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const name of TOOL_FOLDERS)
    if (!names.includes(name) && (await whyNot(root, name)) === null) found.push(name);
  return found;
}
