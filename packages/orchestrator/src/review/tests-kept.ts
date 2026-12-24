/**
 * Whether the tests are still the ones that were there (plan §7.6: "A changed or deleted test counts as a failed check"). Whoever works on a
 * goal could also reach it by changing what measures it. So each test, and each setting that says which tests run, is compared with what it
 * was when the run began. New tests in new files are welcome.
 *
 * The files are read and compared here. What git says about them is not enough: a command can tell git to look away.
 */
import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { gitIn } from "@harness/context";
import { stoppedByFile } from "./make-rules.ts";
import {
  canDecide,
  changedParts,
  counts,
  decides,
  digest,
  linesAbout,
  namedFiles,
  type Parts,
  partsIn,
} from "./tests-parts.ts";

/** How the tests stood when the run began: every file that is not as in the commit, or all of them when there is no commit. */
export interface TestsBefore {
  readonly base: string | null;
  /** Null: the file was not there. */
  readonly files: Readonly<Record<string, Parts | null>>;
  /** What the commands of the tests start and whose name alone does not say it. The whole file counts. */
  readonly named?: readonly string[];
  /** Names at the top of the project that nobody had. Make would take such a file for its rules, or for the result of a rule. */
  readonly free?: readonly string[];
}

/** Reading more than this takes longer than the tests themselves. */
const MOST_FILES = 20_000;
/** What goes into the record of the run. */
const MOST_KEPT = 2_000;
const MOST_BYTES = 8 << 20;
/** Make reads the first one that is there. */
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"] as const;

/** Looks at the tests of a project before the run changes anything. `commands` are the ones that measure it at the end. */
export async function testsBefore(
  root: string,
  base: string | null,
  commands: readonly string[] = [],
): Promise<TestsBefore> {
  const files: Record<string, Parts | null> = {};
  const all = await everyFile(root, base);
  const tops = await textsOf(root, ["package.json", ...MAKEFILES]);
  const named = namedFiles([...commands, ...linesAbout(tops)], all).filter(
    (path) => !counts(path, true),
  );
  const isNamed = new Set(named);
  const known = base === null ? new Map<string, Committed>() : await committed(root, base, isNamed);
  for (const [path, one] of known) {
    const bytes = await bytesOf(root, path, one.isLink);
    if (bytes !== null && blobOf(bytes) === one.blob) continue;
    files[path] = bytes === null ? null : partsOf(path, bytes, one.isLink || isNamed.has(path));
  }
  for (const path of [...all, ...(await leftOut(root))]) {
    if (known.has(path) || !(counts(path, false) || isNamed.has(path))) continue;
    const bytes = await bytesOf(root, path);
    if (bytes !== null) files[path] = partsOf(path, bytes, isNamed.has(path));
  }
  if (Object.keys(files).length > MOST_KEPT)
    throw new RangeError(
      "too many tests are not committed, so nobody could say later which of them were changed. Commit them first",
    );
  return { base, files, named, free: await freeNames(root, tops) };
}

/** A test that is not as it was, and what is different about it. */
export interface Change {
  readonly path: string;
  readonly what: string;
}

export const changeText = ({ path, what }: Change): string => `${path}: ${what}`;

/**
 * The tests that are not as they were, each with what is different. `isFree` says which files the person has named, because then their change
 * is what was asked for.
 */
export async function testsChanged(
  root: string,
  { base, files, named = [], free = [] }: TestsBefore,
  isFree: (path: string) => boolean,
): Promise<readonly Change[]> {
  const isNamed = new Set(named);
  const known = base === null ? new Map<string, Committed>() : await committed(root, base, isNamed);
  const found: Change[] = [];
  const compare = (path: string, before: Parts, now: Parts | null) => {
    if (Object.keys(before).length === 0) return;
    for (const what of changedParts(before, now)) found.push({ path, what });
  };
  for (const [path, before] of Object.entries(files)) {
    if (before === null || isFree(path)) continue;
    const isWhole = isNamed.has(path) || known.get(path)?.isLink === true;
    const bytes = await bytesOf(root, path, known.get(path)?.isLink);
    compare(path, before, bytes === null ? null : partsOf(path, bytes, isWhole));
  }
  const git = gitIn(root);
  for (const [path, { blob, isLink }] of known) {
    if (Object.hasOwn(files, path) || isFree(path)) continue;
    const bytes = await bytesOf(root, path, isLink);
    if (bytes !== null && blobOf(bytes) === blob) continue;
    const isWhole = isLink || isNamed.has(path);
    const before = partsOf(path, Buffer.from(await git(["cat-file", "blob", blob])), isWhole);
    compare(path, before, bytes === null ? null : partsOf(path, bytes, isWhole));
  }
  for (const path of new Set([...(await everyFile(root, base)), ...(await leftOut(root))])) {
    const isNew = !known.has(path) && !Object.hasOwn(files, path);
    const wasGone = Object.hasOwn(files, path) && files[path] === null;
    if (!(isNew || wasGone) || !canDecide(path) || isFree(path)) continue;
    const bytes = await bytesOf(root, path);
    if (bytes !== null && decides(path, bytes.toString("utf8")))
      found.push({ path, what: "it is new, and it says which tests run" });
  }
  const stopped = new Set(await stoppedIn(root));
  for (const path of free) {
    if (isFree(path) || !(await isThere(join(root, path)))) continue;
    if (MAKEFILES.some((one) => one === path))
      found.push({ path, what: "it is new, and make reads it in place of the one that was there" });
    else if (stopped.has(path))
      found.push({
        path,
        what: "it is new, and make takes it for the result of this rule, so the rule does not run any more",
      });
  }
  return found.sort((one, other) => (changeText(one) < changeText(other) ? -1 : 1));
}

/** The whole content of these files as they are now, to see later whether anybody has touched them since. */
export async function standOf(
  root: string,
  paths: readonly string[],
): Promise<Readonly<Record<string, string | null>>> {
  const one = async (path: string) => {
    const bytes = await bytesOf(root, path, true);
    return [path, bytes === null ? null : digest(bytes.toString("latin1"))] as const;
  };
  return Object.fromEntries(await Promise.all([...new Set(paths)].map(one)));
}

/** How the tests stand now, and only for these files how they stood when an earlier task began. */
export async function heldFrom(
  root: string,
  now: TestsBefore,
  then: TestsBefore,
  paths: readonly string[],
): Promise<TestsBefore> {
  const isNamed = new Set(then.named);
  const known =
    then.base === null ? new Map<string, Committed>() : await committed(root, then.base, isNamed);
  const files: Record<string, Parts | null> = { ...now.files };
  const free = new Set(now.free);
  for (const path of new Set(paths)) {
    if (then.free?.includes(path)) free.add(path);
    const one = known.get(path);
    if (Object.hasOwn(then.files, path)) files[path] = then.files[path] ?? null;
    else if (one === undefined) files[path] = null;
    else {
      const text = await gitIn(root)(["cat-file", "blob", one.blob]);
      files[path] = partsOf(path, Buffer.from(text), one.isLink || isNamed.has(path));
    }
  }
  const named = new Set([...(now.named ?? []), ...paths.filter((path) => isNamed.has(path))]);
  return { base: now.base, files, named: [...named], free: [...free] };
}

const partsOf = (path: string, bytes: Buffer, isWhole: boolean): Parts =>
  isWhole ? { file: digest(bytes.toString("utf8")) } : partsIn(path, bytes.toString("utf8"));

interface Committed {
  readonly blob: string;
  readonly isLink: boolean;
}

/** The files of the commit that count, with the names of their contents. A link counts when it leads to tests. */
async function committed(
  root: string,
  base: string,
  isNamed: ReadonlySet<string>,
): Promise<Map<string, Committed>> {
  const list = await gitIn(root)(["ls-tree", "-r", "-z", base]);
  const known = new Map<string, Committed>();
  for (const line of list.split("\0")) {
    const [, mode, blob, path] = /^(100\d{3}|120000) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line) ?? [];
    if (blob === undefined || path === undefined) continue;
    const isLink = mode === "120000";
    if (counts(path, true) || isNamed.has(path) || (isLink && counts(`${path}/a`, true)))
      known.set(path, { blob, isLink });
  }
  if (known.size <= MOST_FILES) return known;
  throw new RangeError(`this project has ${known.size} files with tests, too many to compare them`);
}

/** Every file that git shows. */
async function everyFile(root: string, base: string | null): Promise<readonly string[]> {
  try {
    return await listed(root, ["--others", "--cached", "--exclude-standard"]);
  } catch (error) {
    // A folder without git has no commit either, and then nothing could be compared.
    if (base !== null) throw error;
    throw new RangeError(
      "this project has no git, so nobody could say later whether the tests are still the same",
    );
  }
}

/** What git leaves out and what can decide about the tests all the same. Whole folders that it leaves out are not looked into. */
const leftOut = async (root: string): Promise<readonly string[]> =>
  (await listed(root, ["--others", "--ignored", "--exclude-standard", "--directory"])).filter(
    canDecide,
  );

const listed = async (root: string, words: readonly string[]): Promise<readonly string[]> =>
  [...new Set((await gitIn(root)(["ls-files", ...words, "-z"])).split("\0"))].filter(
    (path) => path !== "",
  );

async function textsOf(
  root: string,
  names: readonly string[],
): Promise<Readonly<Record<string, string | null>>> {
  const read = async (name: string) =>
    [name, (await bytesOf(root, name))?.toString("utf8") ?? null] as const;
  return Object.fromEntries(await Promise.all(names.map(read)));
}

/** The rules in the file that make reads, whose work a file with their name would stop. */
async function stoppedIn(root: string): Promise<readonly string[]> {
  const texts = await textsOf(root, MAKEFILES);
  return stoppedByFile(MAKEFILES.map((name) => texts[name]).find((text) => text != null) ?? "");
}

async function freeNames(
  root: string,
  texts: Readonly<Record<string, string | null>>,
): Promise<readonly string[]> {
  const first = MAKEFILES.findIndex((name) => texts[name] != null);
  if (first < 0) return [];
  const names = [...MAKEFILES.slice(0, first), ...(await stoppedIn(root))];
  const isTaken = await Promise.all(names.map((name) => isThere(join(root, name))));
  return names.filter((name, at) => isTaken[at] === false && !name.includes("/"));
}

const isThere = (place: string): Promise<boolean> =>
  lstat(place).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
      throw error;
    },
  );

/** Null when there is no file. A link is no file: it could lead to another one tomorrow. Where one was, the place that it names counts. */
async function bytesOf(root: string, path: string, wasLink = false): Promise<Buffer | null> {
  const place = join(root, path);
  try {
    const stat = await lstat(place);
    if (wasLink && stat.isSymbolicLink()) return await readlink(place, { encoding: "buffer" });
    const { size } = stat;
    if (!stat.isFile()) return null;
    if (size > MOST_BYTES) throw new RangeError(`${path} is too large to be compared`);
    return await readFile(place);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** The name that git gives a content. */
const blobOf = (bytes: Buffer): string =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/**
 * The files that the person has named one by one as what may change. A folder is too wide for that, and a test that somebody only speaks of
 * ("make tests/a.test.ts pass") is the one that has to stay.
 */
export function namedIn(scope: readonly string[]): (path: string) => boolean {
  const named = new Set(scope.map((path) => path.normalize("NFC").replace(/^(?:\.\/)+/, "")));
  return (path) => named.has(path.normalize("NFC"));
}
