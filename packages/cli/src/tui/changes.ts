/**
 * What a run has changed in the files of its project. The kernel keeps only the digests of a written file, and a command may change files
 * too. So the state before the run is remembered: the commit, and a private copy of each file that had changes in no commit. What the
 * person had changed before is then not taken for the work of the run.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { copyFile, lstat, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { type GitRunner, gitIn, readGit } from "@harness/context";
import { isPrivateFile } from "@harness/importers";

export interface DiffLine {
  /** `~`: some equal lines are left out here. */
  readonly sign: " " | "+" | "-" | "~";
  /** The number of the line before and now, or null where it is not. */
  readonly old: number | null;
  readonly now: number | null;
  readonly text: string;
}

export interface FileChange {
  readonly path: string;
  readonly how: "new" | "changed" | "deleted";
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly DiffLine[];
  /** Why there are no lines, or not all of them. */
  readonly why: string | null;
}

const MOST_COPIES = 500;
const MOST_BYTES = 1 << 20;
/** More files are only counted by their names. */
const MOST_DIFFS = 100;
const MOST_LINES = 2_000;
const AT_ONCE = 6;
/** One question to git about one file. Whoever waits for the changes shall not wait for something that never comes. */
const GIT = { timeout: 20_000 };

const NO_GIT = "without git nobody knows what was there before";
const PRIVATE = "it may hold keys, so it is not shown";
const NOT_PLAIN = "it is no plain file";
const TOO_BIG = "it is too big to show what was there before";

/** A file as it was: a copy of it, nothing, or a reason why nobody can say it. */
type Was =
  | { readonly copy: string | null }
  /** Only its digest is kept, to see whether it is another one now. */
  | { readonly why: string; readonly sha256: string | null };

export class Before {
  readonly #root: string;
  readonly #git: GitRunner | null;
  /** The commit before the run, or null before the first one. */
  readonly #base: string | null;
  readonly #dirty: ReadonlyMap<string, Was>;

  private constructor(
    root: string,
    git: GitRunner | null,
    base: string | null,
    dirty: ReadonlyMap<string, Was>,
  ) {
    this.#root = root;
    this.#git = git;
    this.#base = base;
    this.#dirty = dirty;
  }

  /** Looks at the project before the run. `keep` is an empty folder that only this program can read. */
  static async look(root: string, keep: string): Promise<Before> {
    const git = gitIn(root, GIT);
    const state = await readGit(git);
    if (state === null) return new Before(root, null, null, new Map());
    const dirty = new Map<string, Was>();
    await inTurns([...state.changed.entries()], async ([at, path]) => {
      dirty.set(path, await kept(join(root, path), path, join(keep, `${at}`), at));
    });
    return new Before(root, git, state.head, dirty);
  }

  /** A copy of the project that was made for the run began with exactly this commit. `signal`: nobody waits for the changes any more. */
  static clean(root: string, base: string | null, signal?: AbortSignal): Before {
    const git = gitIn(root, signal === undefined ? GIT : { ...GIT, signal });
    return new Before(root, git, base, new Map());
  }

  /** `written`: files that the record of the run names, relative to the project. */
  async changes(written: readonly string[]): Promise<FileChange[]> {
    if (this.#git === null) return [...new Set(written)].sort().map((path) => only(path, NO_GIT));
    const state = await readGit(this.#git);
    const committed =
      this.#base === null || state === null || state.head === this.#base
        ? []
        : (await this.#git(["diff", "--name-only", "-z", "--no-renames", this.#base, "HEAD"]))
            .split("\0")
            .filter((path) => path !== "");
    const paths = new Set([...this.#dirty.keys(), ...(state?.changed ?? []), ...committed]);
    for (const path of written) paths.add(path);
    const found: FileChange[] = [];
    await inTurns([...[...paths].sort().entries()], async ([at, path]) => {
      const change = await this.#changeOf(path, at);
      if (change !== null) found.push(change);
    });
    return found.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async #changeOf(path: string, at: number): Promise<FileChange | null> {
    const was = this.#dirty.get(path);
    const place = join(this.#root, path);
    const now = await statAt(place);
    if (now?.isDirectory() === true) return null;
    if (was !== undefined && "why" in was)
      return was.sha256 === (await digestOf(place)) ? null : only(path, was.why);
    if (now !== null && !(await isPlain(place, now))) return only(path, NOT_PLAIN);
    if (isPrivateFile(path)) return (await this.#isInCommit(path)) ? null : only(path, PRIVATE);
    if (at >= MOST_DIFFS) return only(path, `only the first ${MOST_DIFFS} files are shown`);
    if (now !== null && now.size > MOST_BYTES) return only(path, TOO_BIG);
    const copy = was === undefined ? undefined : was.copy;
    // A file that was clean is compared with the commit, and one that was not with its copy.
    const isInCommit = was === undefined && (await this.#hasInBase(path));
    const text = isInCommit
      ? await this.#diff([...HOW, "--no-renames", this.#base ?? "", "--", path])
      : await this.#diff(filesOf(copy, now === null ? null : path));
    const hadOne = isInCommit || typeof copy === "string";
    const how = !hadOne ? "new" : now === null ? "deleted" : "changed";
    return text === "" ? null : { path, how, ...linesIn(text) };
  }

  /** The file is as the commit has it. Git compares them, and only the answer comes here. */
  async #isInCommit(path: string): Promise<boolean> {
    if (!(await this.#hasInBase(path))) return false;
    const args = ["diff", "--quiet", "--no-ext-diff", this.#base ?? "", "--", path];
    return (await this.#diff(args)) === "";
  }

  async #hasInBase(path: string): Promise<boolean> {
    if (this.#base === null || this.#git === null) return false;
    return (await this.#git(["ls-tree", "-z", "--name-only", this.#base, "--", path])) !== "";
  }

  async #diff(args: readonly string[]): Promise<string> {
    return this.#git === null ? "" : diffOf(this.#git, args);
  }
}

/** Two versions of one file, of which the new one is nowhere on the disk. `keep` is a folder that only this program can read. */
export async function compared(
  keep: string,
  path: string,
  was: string | null,
  now: string,
): Promise<FileChange> {
  const names = [`${randomUUID()}-was`, `${randomUUID()}-now`] as const;
  const mode = { mode: 0o600 };
  try {
    if (was !== null) await writeFile(join(keep, names[0]), was, mode);
    await writeFile(join(keep, names[1]), now, mode);
    const args = filesOf(was === null ? null : names[0], names[1]);
    const text = await diffOf(gitIn(keep, GIT), args);
    return { path, how: was === null ? "new" : "changed", ...linesIn(text) };
  } finally {
    for (const name of names) await rm(join(keep, name), { force: true });
  }
}

/** Git ends with 1 when there is a difference and nobody has asked for it in a repository. */
async function diffOf(git: GitRunner, args: readonly string[]): Promise<string> {
  try {
    return await git(args);
  } catch (error) {
    const { code, stdout } = error as { code?: unknown; stdout?: unknown };
    if (code === 1 && typeof stdout === "string") return stdout === "" ? "differs" : stdout;
    throw error;
  }
}

/** No program that the repository names is started, and no color is in the text. */
const HOW = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=3"];

const filesOf = (was: string | null | undefined, now: string | null): string[] => [
  ...HOW,
  "--no-index",
  "--",
  was ?? "/dev/null",
  now ?? "/dev/null",
];

const only = (path: string, why: string): FileChange => ({
  path,
  how: "changed",
  added: 0,
  removed: 0,
  lines: [],
  why,
});

async function kept(place: string, path: string, copy: string, at: number): Promise<Was> {
  if (isPrivateFile(path)) return { why: PRIVATE, sha256: await digestOf(place) };
  const now = await statAt(place);
  if (now === null) return { copy: null };
  if (!now.isFile()) return { why: NOT_PLAIN, sha256: null };
  if (now.size > MOST_BYTES || at >= MOST_COPIES)
    return { why: TOO_BIG, sha256: await digestOf(place) };
  await copyFile(place, copy);
  return { copy };
}

/** Null when nothing is there. Every other failure is said, because "deleted" would be wrong then. */
async function statAt(place: string): Promise<Stats | null> {
  try {
    return await lstat(place);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/**
 * A file, or a link, of which git shows only where it leads. Git opens a pipe and waits until somebody writes into it, also when it is only
 * at the end of a link.
 */
async function isPlain(place: string, now: Stats): Promise<boolean> {
  if (!now.isSymbolicLink()) return now.isFile();
  try {
    return !(await stat(place)).isFIFO();
  } catch {
    // intentionally ignored: a link that leads nowhere is a link all the same
    return true;
  }
}

/** Null for what is not there, and for what is no plain file. */
async function digestOf(place: string): Promise<string | null> {
  if ((await statAt(place))?.isFile() !== true) return null;
  const hash = createHash("sha256");
  await pipeline(createReadStream(place), hash);
  return hash.digest("hex");
}

/** Reads what `git diff` writes about one file. */
function linesIn(diff: string): Omit<FileChange, "path" | "how"> {
  const lines: DiffLine[] = [];
  let [added, removed, old, now] = [0, 0, 0, 0];
  let isBody = false;
  for (const line of diff.split("\n")) {
    const place = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (place !== null) {
      if (isBody) lines.push({ sign: "~", old: null, now: null, text: "" });
      isBody = true;
      [old, now] = [Number(place[1]), Number(place[2])];
      continue;
    }
    if (!isBody || line === "") continue;
    const [sign, text] = [line[0], line.slice(1)];
    if (sign === "+") {
      lines.push({ sign, old: null, now, text });
      now += 1;
      added += 1;
    } else if (sign === "-") {
      lines.push({ sign, old, now: null, text });
      old += 1;
      removed += 1;
    } else if (sign === " ") {
      lines.push({ sign, old, now, text });
      old += 1;
      now += 1;
    }
  }
  if (!isBody) return { added, removed, lines, why: whyNone(diff) };
  const why = lines.length > MOST_LINES ? `only its first ${MOST_LINES} lines are shown` : null;
  return { added, removed, lines: lines.slice(0, MOST_LINES), why };
}

function whyNone(diff: string): string | null {
  if (/^Binary files /m.test(diff)) return "it is no text";
  if (/^(?:old|new) mode /m.test(diff)) return "only its rights are others";
  return "it is empty";
}

/** A few at a time: each one starts programs. */
async function inTurns<T>(all: readonly T[], act: (one: T) => Promise<void>): Promise<void> {
  const rest = [...all];
  const worker = async () => {
    for (let one = rest.shift(); one !== undefined; one = rest.shift()) await act(one);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}
