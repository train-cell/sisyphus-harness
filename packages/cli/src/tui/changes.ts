/**
 * What a run has changed in the files of its project. The kernel keeps only the digests of a written file, and a command may change files
 * too. So the state before the run is remembered: the commit, and a private copy of each file that had changes in no commit. What the
 * person had changed before is then not taken for the work of the run. Git never opens a file of the project here: it compares copies that
 * were read through held folders (`work/held-file.ts`), so a folder that a run has exchanged for a link shows nothing from outside of the project.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { type GitRunner, gitIn, readGit } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import type { Found as FoundThen } from "../work/found.ts";
import { digestOf, type Found, inFolder } from "../work/held-file.ts";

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
  /** The lines that are left out, when there are more than the shown ones. */
  readonly missing?: number;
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
const NOT_KEPT = "nobody has kept what it was before this task";
const ELSEWHERE = "its folder leads to another place now, so it is not shown";

/** A file as it was: a copy of it, nothing, what the record of the run has of it, or a reason why nobody can say it. */
type Was =
  | { readonly copy: string | null }
  | { readonly found: FoundThen }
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
      dirty.set(path, await kept(root, path, join(keep, `${at}`), at));
    });
    return new Before(root, git, state.head, dirty);
  }

  /**
   * The run began with exactly this commit, and with the files that it has found beside it (`work/found.ts`). `signal`: nobody waits for the
   * changes any more.
   */
  static clean(
    root: string,
    base: string | null,
    signal?: AbortSignal,
    found: ReadonlyMap<string, FoundThen> = new Map(),
  ): Before {
    const git = gitIn(root, signal === undefined ? GIT : { ...GIT, signal });
    return new Before(
      root,
      git,
      base,
      new Map([...found].map(([path, one]) => [path, { found: one }])),
    );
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
    // Only this program can read it.
    const keep = await mkdtemp(join(tmpdir(), "changes-"));
    try {
      await inTurns([...[...paths].sort().entries()], async ([at, path]) => {
        const change = await this.#changeOf(path, at, join(keep, `${at}`));
        if (change !== null) found.push(change);
      });
    } finally {
      await rm(keep, { recursive: true, force: true });
    }
    return found.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** `tree` is a folder of its own for this file: its copy lies there under the name that it has in the project. */
  async #changeOf(path: string, at: number, tree: string): Promise<FileChange | null> {
    let was = this.#dirty.get(path);
    if (was !== undefined && "found" in was) {
      if (await was.found.isStill(this.#root)) return null;
      const copy = await copyOf(was.found, `${tree}-was`);
      if (copy === "not kept") return only(path, isPrivateFile(path) ? PRIVATE : NOT_KEPT);
      was = { copy };
    }
    if (was !== undefined && "why" in was)
      return was.sha256 === (await digestOf(this.#root, path)) ? null : only(path, was.why);
    const now = await inFolder(this.#root, path, MOST_BYTES);
    if (now.kind === "folder") return null;
    if (now.kind === "other") return only(path, NOT_PLAIN);
    if (isPrivateFile(path)) return (await this.#isInCommit(path)) ? null : only(path, PRIVATE);
    if (at >= MOST_DIFFS) return only(path, `only the first ${MOST_DIFFS} files are shown`);
    if (now.kind === "big") return only(path, TOO_BIG);
    const copy = was === undefined ? undefined : was.copy;
    // A file that was clean is compared with the commit, and one that was not with its copy.
    const isInCommit = was === undefined && isInside(path) && (await this.#hasInBase(path));
    const hadOne = isInCommit || typeof copy === "string";
    // The project has this file no more. Nobody looks at what lies at the other place.
    if (now.kind === "elsewhere" && !hadOne) return only(path, ELSEWHERE);
    // Also a deleted file needs a folder in which it is not.
    await mkdir(tree, { mode: 0o700 });
    const place = join(tree, path);
    const isThere = await copied(now, place, isInCommit);
    const text = isInCommit
      ? await this.#diff([
          `--work-tree=${tree}`,
          ...HOW,
          "--no-renames",
          this.#base ?? "",
          "--",
          path,
        ])
      : await this.#diff(filesOf(copy, isThere ? place : null));
    const how = !hadOne ? "new" : isThere ? "changed" : "deleted";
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
    const entry = await this.#git(["ls-tree", "-z", this.#base, "--", path]);
    // A folder that was there under this name is not this file.
    return entry !== "" && !entry.startsWith("040000 ");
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

/** The change of one file as a diff reads it, for whoever gets text. */
export function diffText({ path, how, lines, why }: FileChange): string {
  const parts: string[] = [];
  let isNext = true;
  for (const { sign, old, now, text } of lines) {
    if (sign !== "~" && isNext) parts.push(`@@ line ${now ?? old} @@`);
    if (sign !== "~") parts.push(`${sign}${text}`);
    isNext = sign === "~";
  }
  const names = [
    `--- ${how === "new" ? "/dev/null" : path}`,
    `+++ ${how === "deleted" ? "/dev/null" : path}`,
  ];
  return [...names, ...parts, ...(why === null ? [] : [`(${why})`])].join("\n");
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

/** Writes what the record has of a file to this place. Null: there was no file. */
async function copyOf(found: FoundThen, place: string): Promise<string | null | "not kept"> {
  const content = await found.read();
  if (content === null || content === "not kept") return content;
  await writeFile(place, content, { mode: found.isProgram ? 0o700 : 0o600 });
  return place;
}

/** Git takes no name that leads out of the project. */
const isInside = (path: string): boolean => !isAbsolute(path) && !path.split("/").includes("..");

async function kept(root: string, path: string, copy: string, at: number): Promise<Was> {
  if (isPrivateFile(path)) return { why: PRIVATE, sha256: await digestOf(root, path) };
  const now = await inFolder(root, path, at >= MOST_COPIES ? 0 : MOST_BYTES);
  if (now.kind === "nothing" || now.kind === "elsewhere") return { copy: null };
  if (now.kind === "big") return { why: TOO_BIG, sha256: await digestOf(root, path) };
  if (now.kind !== "file") return { why: NOT_PLAIN, sha256: null };
  await copied(now, copy, false);
  return { copy };
}

/**
 * Writes what was found to another place, and says whether there is something. Of a link git shows only where it leads. `asLink`: it is
 * compared with a commit. Two files outside of a commit are compared as they are named, and git would follow a link to a folder there.
 */
async function copied(found: Found, place: string, asLink: boolean): Promise<boolean> {
  if (found.kind !== "file" && found.kind !== "link") return false;
  await mkdir(dirname(place), { recursive: true, mode: 0o700 });
  if (found.kind === "link")
    await (asLink ? symlink(found.to, place) : writeFile(place, found.to, { mode: 0o600 }));
  else await writeFile(place, found.bytes, { mode: found.isProgram ? 0o700 : 0o600 });
  return true;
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
  const missing = lines.length - MOST_LINES;
  const why = missing > 0 ? `only its first ${MOST_LINES} lines are shown` : null;
  return {
    added,
    removed,
    lines: lines.slice(0, MOST_LINES),
    why,
    ...(missing > 0 ? { missing } : {}),
  };
}

function whyNone(diff: string): string | null {
  if (/^Binary files /m.test(diff)) return "it is no text";
  if (/^(?:old|new) mode /m.test(diff)) return "only its rights are others";
  return "it is empty";
}

/** A few at a time: each one starts programs. */
async function inTurns<T>(all: readonly T[], act: (one: T) => Promise<void>): Promise<void> {
  const rest = [...all];
  const failures: unknown[] = [];
  const worker = async () => {
    for (let one = rest.shift(); one !== undefined; one = rest.shift()) {
      try {
        await act(one);
      } catch (error) {
        failures.push(error);
        rest.length = 0;
      }
    }
  };
  // Nobody works on when this returns, also after a failure: the caller takes away the folder in which they write.
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (failures.length > 0) throw failures[0];
}
