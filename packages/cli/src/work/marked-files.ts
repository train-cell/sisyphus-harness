/**
 * Which marks of a project (`marks.ts`) a person has just written. Whoever can write into the project could give orders with them, so only a mark
 * counts that is new since the last look, in a file that was saved since then, and that git does not know: what a pull, a merge or another branch
 * brings in is of somebody else. The program reads the files and asks git. Nothing leaves this computer here.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { type GitRunner, gitIn } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import { lookAt } from "../look-at.ts";
import { inFolder } from "../tui/held-file.ts";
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

/** What a task of ours has written, so that no mark in it counts. `isUnsure`: it may have written more than its record names. */
export interface Ours {
  readonly paths: ReadonlySet<string>;
  readonly isUnsure: boolean;
}

export class MarkedFiles {
  readonly #root: string;
  readonly #git: GitRunner;
  /** How often each mark stood in each file at the last look. */
  #seen: ReadonlyMap<string, number> = new Map();
  /** The keys of the notes that the person has written since the beginning. */
  #told: ReadonlySet<string> = new Set();
  /** When the last look began. */
  #since = Number.POSITIVE_INFINITY;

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

  async look(ours: Ours = { paths: new Set(), isUnsure: false }): Promise<Looked> {
    const since = this.#since;
    this.#since = Date.now();
    const changes = await ownChanges(this.#git, { kind: "diff", base: null, paths: [] });
    const names = [...changes.known, ...changes.fresh].sort().slice(0, MOST_FILES);
    const now = new Map<string, number>();
    const fresh: Placed[] = [];
    const notes: Placed[] = [];
    const told = new Set<string>();
    const left: { mark: Placed; why: string }[] = [];
    for (const path of names) {
      const found = await inFolder(this.#root, path, MOST_BYTES);
      if (found.kind !== "file") continue;
      const marks = marksIn(found.bytes.toString("utf8"));
      if (marks.length === 0) continue;
      const known = await this.#knownToGit(path);
      const savedAt = await stat(join(this.#root, path)).then(
        ({ mtimeMs }) => mtimeMs,
        // intentionally ignored: it has gone in this moment, so nobody has saved it
        () => 0,
      );
      for (const mark of marks) {
        const key = `${path}\n${keyOf(mark)}`;
        const count = (now.get(key) ?? 0) + 1;
        now.set(key, count);
        const isOld = count <= (this.#seen.get(key) ?? 0) || count <= (known.get(keyOf(mark)) ?? 0);
        const placed = { ...mark, path };
        if (this.#told.has(key)) {
          told.add(key);
          notes.push(placed);
          continue;
        }
        if (isOld || savedAt < since) continue;
        const why = isPrivateFile(path)
          ? "the file may hold keys"
          : ours.paths.has(path)
            ? "the task has written this file"
            : ours.isUnsure
              ? "nobody knows whether the task has written it"
              : null;
        if (why !== null) left.push({ mark: placed, why });
        else if (mark.kind !== "note") fresh.push(placed);
        else {
          told.add(key);
          notes.push(placed);
        }
      }
    }
    this.#seen = now;
    const isNew = fresh.length > 0 || told.size > this.#told.size;
    if (isNew && (await this.#isUnfinished())) {
      const why = "a merge or a rebase is not finished, so it may be of somebody else";
      return { fresh: [], notes: [], left: [...left, ...fresh.map((mark) => ({ mark, why }))] };
    }
    this.#told = told;
    return { fresh, notes, left };
  }

  /** The marks of the last commit, and of what is staged: a merge or a stash brings a file in there first, before a person has touched it. */
  async #knownToGit(path: string): Promise<ReadonlyMap<string, number>> {
    const most = new Map<string, number>();
    for (const at of ["HEAD:./", ":./"]) {
      const text = await this.#git(["cat-file", "blob", `${at}${path}`]).catch(
        // intentionally ignored: a new file is in neither of them, and before the first commit there is no HEAD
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
