/**
 * Which marks of a project (`marks.ts`) a person has just written. Whoever can write into the project could give orders with them, so only a mark
 * counts that is new since the last look, in a file that was saved since then, and that git does not know: what a pull, a merge or another branch
 * brings in is of somebody else. The program reads the files and asks git. Nothing leaves this computer here.
 */
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type GitRunner, gitIn } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import { lookAt } from "../look-at.ts";
import { inFolder } from "./held-file.ts";
import { keyOf, marksIn, type Placed } from "./marks.ts";
import { ownChanges } from "./own-changes.ts";

const MOST_BYTES = 1 << 20;
/** More files than this are changed at once only when a program has changed them. */
const MOST_FILES = 2_000;
/** Work of git that is not finished leaves files in the project that a person has not written. */
const UNFINISHED = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
];

export interface Looked {
  /** Orders and questions that the person has written since the last look, in the order of the files and the lines. */
  readonly fresh: readonly Placed[];
  /** What the person has written for the model to know, since the beginning, and that still stands there. */
  readonly notes: readonly Placed[];
  /** New, and no word of the person, or not certainly. Each with the reason. */
  readonly left: readonly { readonly mark: Placed; readonly why: string }[];
}

/** What tasks have written, so that no mark in it counts. `isUnsure`: they may have written more than their records name. */
export interface Ours {
  readonly paths: ReadonlySet<string>;
  readonly isUnsure: boolean;
}

/** Of a task that this program has not begun, for example in another terminal. `since`: when the last look began, in milliseconds. */
export type Others = (since: number) => Promise<Ours>;
export const NOTHING: Ours = { paths: new Set(), isUnsure: false };

export class MarkedFiles {
  readonly #root: string;
  readonly #git: GitRunner;
  /** How often each mark stood in each file when it was last there to be read. */
  #seen: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map();
  /** The keys of the notes that the person has written since the beginning. */
  #told: ReadonlySet<string> = new Set();
  /** When the last look began. */
  #since = Number.POSITIVE_INFINITY;
  #changed = 0;
  /** Where git keeps the list of the stashes, and how it was at the last look. */
  #stashLog: string | null = null;
  #stash: string | null = null;

  private constructor(root: string) {
    this.#root = root;
    this.#git = gitIn(root);
  }

  /** What stands in the files now is the beginning, and no order. */
  static async open(root: string): Promise<MarkedFiles> {
    const files = new MarkedFiles(root);
    await files.look();
    return files;
  }

  /** How many files are changed when they are too many to look at all of them, or null. */
  get tooMany(): number | null {
    return this.#changed > MOST_FILES ? this.#changed : null;
  }

  async look(ours = NOTHING, others: Others = async () => NOTHING): Promise<Looked> {
    const since = this.#since;
    this.#since = Date.now();
    const changes = await ownChanges(this.#git, { kind: "diff", base: null, paths: [] });
    this.#changed = changes.known.length + changes.fresh.length;
    const names = [...changes.known, ...changes.fresh].sort().slice(0, MOST_FILES);
    const isStashed = await this.#isStashed();
    const seen = await this.#awayFrom(names);
    const away = new Set(seen.keys());
    const fresh: Placed[] = [];
    const notes: Placed[] = [];
    const told = new Set<string>();
    const left: { mark: Placed; why: string }[] = [];
    let theirs: Ours | null = null;
    for (const path of names) {
      const found = await inFolder(this.#root, path, MOST_BYTES);
      const before = this.#seen.get(path);
      if (found.kind !== "file") {
        // A file that is away in this moment comes back with its old marks: an editor puts a new one in its place.
        if (before !== undefined) seen.set(path, before);
        away.add(path);
        continue;
      }
      const marks = marksIn(found.bytes.toString("utf8"));
      if (marks.length === 0) continue;
      const now = new Map<string, number>();
      seen.set(path, now);
      const known = await this.#knownToGit(path);
      const savedAt = await stat(join(this.#root, path)).then(
        ({ mtimeMs }) => mtimeMs,
        // intentionally ignored: it has gone in this moment, so nobody has saved it
        () => 0,
      );
      for (const mark of marks) {
        const own = keyOf(mark);
        const key = `${path}\n${own}`;
        const count = (now.get(own) ?? 0) + 1;
        now.set(own, count);
        const isOld = count <= (before?.get(own) ?? 0) || count <= (known.get(own) ?? 0);
        const placed = { ...mark, path };
        if (this.#told.has(key)) {
          told.add(key);
          notes.push(placed);
          continue;
        }
        if (isOld || savedAt < since) continue;
        theirs ??= await others(since);
        const why = isPrivateFile(path)
          ? "the file may hold keys"
          : ours.paths.has(path)
            ? "the task has written this file"
            : theirs.paths.has(path)
              ? "another task has written this file"
              : isStashed
                ? "a stash has changed, so it may be from before"
                : ours.isUnsure
                  ? "nobody knows whether the task has written it"
                  : theirs.isUnsure
                    ? "nobody knows whether another task has written it"
                    : null;
        if (why !== null) left.push({ mark: placed, why });
        else if (mark.kind !== "note") fresh.push(placed);
        else {
          told.add(key);
          notes.push(placed);
        }
      }
    }
    this.#seen = seen;
    for (const key of this.#told) if (away.has(key.slice(0, key.indexOf("\n")))) told.add(key);
    const isNew = fresh.length > 0 || told.size > this.#told.size;
    if (isNew && (await this.#isUnfinished())) {
      const why = "a merge or a rebase is not finished, so it may be of somebody else";
      return { fresh: [], notes: [], left: [...left, ...fresh.map((mark) => ({ mark, why }))] };
    }
    this.#told = told;
    return { fresh, notes, left };
  }

  /** The marks of the files that are gone, as git sees it too. One that is there and not changed any more has only what its commit has. */
  async #awayFrom(names: readonly string[]): Promise<Map<string, ReadonlyMap<string, number>>> {
    const away = new Map<string, ReadonlyMap<string, number>>();
    const changed = new Set(names);
    for (const [path, marks] of this.#seen)
      if (!changed.has(path) && (await lookAt(join(this.#root, path))) === null)
        away.set(path, marks);
    return away;
  }

  /** Whether somebody has put a stash away or taken one out since the last look. What it brings is from before. */
  async #isStashed(): Promise<boolean> {
    this.#stashLog ??= (await this.#git(["rev-parse", "--git-path", "logs/refs/stash"])).trim();
    const log = await lookAt(resolve(this.#root, this.#stashLog));
    const [before, now] = [this.#stash, log === null ? "none" : `${log.mtimeMs} ${log.size}`];
    this.#stash = now;
    return before !== null && before !== now;
  }

  /** The marks of the last commit, of what is staged and of the last stash: a merge brings a file in there first, before a person has touched it. */
  async #knownToGit(path: string): Promise<ReadonlyMap<string, number>> {
    const most = new Map<string, number>();
    for (const at of ["HEAD:./", ":./", "refs/stash:./", "refs/stash^3:./"]) {
      const text = await this.#git(["cat-file", "blob", `${at}${path}`]).catch(
        // intentionally ignored: a new file is in none of them, and before the first commit there is no HEAD
        () => "",
      );
      const counts = new Map<string, number>();
      for (const mark of marksIn(text)) counts.set(keyOf(mark), (counts.get(keyOf(mark)) ?? 0) + 1);
      for (const [key, count] of counts) most.set(key, Math.max(count, most.get(key) ?? 0));
    }
    return most;
  }

  async #isUnfinished(): Promise<boolean> {
    const places = UNFINISHED.flatMap((name) => ["--git-path", name]);
    const paths = (await this.#git(["rev-parse", ...places])).split("\n").filter(Boolean);
    const there = await Promise.all(paths.map((path) => lookAt(join(this.#root, path))));
    return there.some((one) => one !== null);
  }
}
