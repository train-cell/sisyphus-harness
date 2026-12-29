/**
 * Where the parts of a task come together (plan H4: "one writer per file set", "verify the integrated diff"). The stage is a copy of the
 * project with a branch of its own. A part comes in as one commit, is tried there, and only then does the branch move. So whatever goes
 * wrong with a part, everything accepted before it stays as it was.
 *
 * Git works here only in copies that this program has made. It runs no hook, and no filter that the repository itself brings.
 */
import { rm } from "node:fs/promises";
import { type GitRunner, gitIn } from "@harness/context";
import { BRAND } from "@harness/protocol";
import { OrchestratorError } from "../errors.ts";

/** A copy of the project in which one worker works. */
export interface Copy {
  readonly folder: string;
  readonly branch: string;
  /** The commit with which it began. */
  readonly base: string;
}

/** Whose work a commit holds. */
export interface Work {
  readonly card: string;
  readonly run_id: string;
  readonly title: string;
}

export interface Kept {
  /** Null when nothing was changed. */
  readonly commit: string | null;
  readonly files: readonly string[];
}

export type Tried = { readonly commit: string } | { readonly conflicts: readonly string[] };

/** What each copy gets although no commit has it, such as the folder in which a tool keeps what the tests need. */
export interface Filler {
  readonly into: (folder: string, signal?: AbortSignal) => Promise<void>;
  /** Those of the ignored names in a copy which are somebody's work, and not what `into` has brought. */
  readonly made: (folder: string, ignored: readonly string[]) => Promise<readonly string[]>;
}

const OURS = [
  ["core.hooksPath", "/dev/null"],
  ["commit.gpgSign", "false"],
  ["user.name", BRAND.name],
  ["user.email", `${BRAND.command}@localhost`],
].flatMap(([name, value]) => ["-c", `${name}=${value}`]);

/** Git in a copy of ours. What it says about a failure goes along, because the person has to read it. */
function writerIn(folder: string): GitRunner {
  const git = gitIn(folder);
  return async (args) => {
    try {
      return await git([...OURS, ...args]);
    } catch (error) {
      const said = String((error as { stderr?: unknown }).stderr ?? error).trim();
      throw new OrchestratorError("ERR_STAGE", `git ${args[0]} in ${folder}: ${said}`);
    }
  };
}

/**
 * One command after the other. Git reads the entries of all copies when it makes one, takes one away or changes a branch, and it breaks off
 * when another git is still writing such an entry. Workers begin and end at the same moment.
 */
function inLine(git: GitRunner): GitRunner {
  let last: Promise<unknown> = Promise.resolve();
  return (args) => {
    const mine = last.then(() => git(args));
    last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  };
}

const namesIn = (list: string): readonly string[] => list.split("\0").filter((one) => one !== "");

export class Stage {
  readonly folder: string;
  readonly branch: string;
  readonly #git: GitRunner;
  readonly #filler: Filler | null;

  constructor(folder: string, branch: string, filler: Filler | null = null) {
    this.folder = folder;
    this.branch = branch;
    this.#git = inLine(writerIn(folder));
    this.#filler = filler;
  }

  /** Where the copy for this try of a part will be, beside the stage. It makes nothing. */
  placeFor(card: string, attempt: number): Pick<Copy, "folder" | "branch"> {
    const name = `${card}-${attempt}`;
    return { folder: `${this.folder}-${name}`, branch: `${this.branch}-${name}` };
  }

  async copy({ folder, branch, base }: Copy, signal?: AbortSignal): Promise<void> {
    await this.#git(["worktree", "add", "--quiet", "-b", branch, "--", folder, base]);
    await this.#filler?.into(folder, signal);
  }

  /** What a worker has made in its copy and git ignores there. It is in no commit, and it goes with the copy. */
  async ignoredWork(copy: Pick<Copy, "folder">): Promise<readonly string[]> {
    const ignored = await ignoredIn(copy);
    return this.#filler === null ? ignored : this.#filler.made(copy.folder, ignored);
  }

  /** Takes a copy away. What is in no commit makes git refuse that. The branch stays, and with it the work. */
  async drop({ folder }: Pick<Copy, "folder">): Promise<void> {
    await this.#git(["worktree", "remove", "--", folder]);
  }

  /** Takes away what there is of a copy in which no worker has been. The program can have been killed while git was still making it. */
  async undo({ folder }: Pick<Copy, "folder">): Promise<void> {
    try {
      // The second word is for the lock with which git holds a copy that is not complete.
      await this.#git(["worktree", "remove", "--force", "--force", "--", folder]);
    } catch (error) {
      if (!String(error).includes("is not a working tree")) throw error;
    }
  }

  /** For whoever begins to work in the stage: a program that was killed may have left something there. */
  async tidy(): Promise<void> {
    await unlock(this.folder);
    await this.back();
  }

  /** The branches of a part whose work is in the whole now, or of a run that never began. */
  async forget(card: string, attempts: readonly number[]): Promise<void> {
    for (const at of attempts) {
      const { branch } = this.placeFor(card, at);
      const found = await this.#git(["for-each-ref", `refs/heads/${branch}`]);
      if (found.trim() !== "") await this.#git(["branch", "--quiet", "-D", "--", branch]);
    }
  }

  /** The branch of this try, when it has a commit that is not in the whole. Null: nothing would be lost with it, or it is not there. */
  async workOn(card: string, attempt: number): Promise<string | null> {
    const { branch } = this.placeFor(card, attempt);
    const name = `refs/heads/${branch}`;
    if ((await this.#git(["for-each-ref", name])).trim() === "") return null;
    const own = await this.#git([
      "rev-list",
      "--count",
      name,
      "--not",
      `refs/heads/${this.branch}`,
    ]);
    return own.trim() === "0" ? null : branch;
  }

  /** The commit that holds everything accepted. */
  async head(): Promise<string> {
    return (
      await this.#git(["rev-parse", "--verify", `refs/heads/${this.branch}^{commit}`])
    ).trim();
  }

  /** Tries the work of a commit in the stage. The branch does not know of it yet. */
  async put(commit: string, work: Work): Promise<Tried> {
    const head = await this.head();
    await this.#git(["checkout", "--quiet", "--detach", head]);
    try {
      await this.#git(["cherry-pick", "--no-commit", commit]);
    } catch (error) {
      const conflicts = namesIn(await this.#git(["diff", "--name-only", "--diff-filter=U", "-z"]));
      await this.back();
      if (conflicts.length === 0) throw error;
      return { conflicts };
    }
    const tree = (await this.#git(["write-tree"])).trim();
    const made = await commitOf(this.#git, tree, head, work);
    await this.#git(["reset", "--quiet", "--soft", made]);
    return { commit: made };
  }

  /** The folder has the tried work again as it came, whatever the checks have made of it. */
  asTried(commit: string): Promise<void> {
    return this.#clean(commit);
  }

  /** What was tried is a part of the whole from now on. What the checks have left behind is not. */
  async accept(commit: string): Promise<void> {
    await this.#clean(commit);
    await this.#git(["checkout", "--quiet", "-B", this.branch, commit]);
  }

  /** As if nothing had been tried. */
  async back(): Promise<void> {
    await this.#clean(`refs/heads/${this.branch}`);
    await this.#git(["checkout", "--quiet", this.branch]);
  }

  /** Looks at the stage as it was accepted, for as long as the look takes. */
  async asAccepted<T>(look: () => Promise<T>): Promise<T> {
    const tried = (await this.#git(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    await this.back();
    try {
      return await look();
    } finally {
      await this.#clean(`refs/heads/${this.branch}`);
      await this.#git(["checkout", "--quiet", "--detach", tried]);
    }
  }

  /** Everything that is in the folder now, as one more commit of the branch. For an agent that works in the stage itself. */
  async takeAll(work: Work): Promise<Kept> {
    const { folder, branch } = this;
    return keep({ folder, branch, base: await this.head() }, work);
  }

  /** The commit of the branch that holds the work of this run, or null. For a worker that finds the stage of another one. */
  async holds(
    { card, run_id }: Pick<Work, "card" | "run_id">,
    since: string,
  ): Promise<string | null> {
    const lines = await this.#git([
      ...["log", "-z", "--format=%H%n%(trailers:key=Part,valueonly)%(trailers:key=Run,valueonly)"],
      `${since}..refs/heads/${this.branch}`,
    ]);
    const found = namesIn(lines).find((entry) => {
      const [, part, run] = entry.split("\n");
      return part === card && run === run_id;
    });
    return found?.split("\n")[0] ?? null;
  }

  /** The change of the whole against this commit, for somebody who reads it. */
  diff(since: string): Promise<string> {
    return this.#git([...READ_ONLY_DIFF, since, `refs/heads/${this.branch}`]);
  }

  /** The files that a commit has changed since the one from which its worker began. */
  async filesOf(commit: string, since: string): Promise<readonly string[]> {
    const words = ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", since, commit];
    return namesIn(await this.#git(words));
  }

  async changedSince(since: string): Promise<readonly string[]> {
    const words = ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", since];
    return namesIn(await this.#git([...words, `refs/heads/${this.branch}`]));
  }

  /** Files that are ignored stay: they are what the checks have built, and the next check needs them again. */
  async #clean(commit: string): Promise<void> {
    await this.#git(["reset", "--quiet", "--hard", commit]);
    await this.#git(["clean", "--quiet", "-ffd"]);
  }
}

/** A diff as text, made without any program that the repository or the person has named for it. */
const READ_ONLY_DIFF = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];

/** A git that was killed leaves its lock, and then no other one can write there. Only whoever has the copy alone may take it away. */
export async function unlock(folder: string): Promise<void> {
  const words = ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"];
  await rm((await writerIn(folder)(words)).replace(/\n$/, ""), { force: true });
}

/** What git ignores in a copy, a folder with nothing else in it as one name with a slash. It is in no commit, and it goes with the copy. */
export async function ignoredIn({ folder }: Pick<Copy, "folder">): Promise<readonly string[]> {
  const words = ["--others", "--ignored", "--exclude-standard", "--directory", "-z"];
  return namesIn(await writerIn(folder)(["ls-files", ...words]));
}

/** The work in a copy as one commit of its branch. Whatever becomes of it, it is not lost any more. */
export async function keep(copy: Copy, work: Work): Promise<Kept> {
  const git = writerIn(copy.folder);
  await git(["add", "--all"]);
  const raw = await git([
    ...["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z"],
    copy.base,
  ]);
  const files: string[] = [];
  const records = namesIn(raw);
  for (let at = 0; at + 1 < records.length; at += 2) {
    const [, mode] = (records[at] ?? "").split(" ");
    const file = records[at + 1] ?? "";
    if (mode === "160000")
      throw new OrchestratorError(
        "ERR_STAGE",
        `${file} is a repository of its own, and git would keep only its name and not its files`,
      );
    files.push(file);
  }
  if (files.length === 0) return { commit: null, files };
  await mustNeedNoFilter(copy.folder, files);
  const tree = (await git(["write-tree"])).trim();
  const commit = await commitOf(git, tree, copy.base, work);
  // A command of the worker may have gone to another branch there, and that one belongs to somebody else.
  await git(["symbolic-ref", "HEAD", `refs/heads/${copy.branch}`]);
  await git(["reset", "--quiet", "--soft", commit]);
  return { commit, files };
}

/**
 * Puts earlier work into a new copy, as changes that nobody has kept yet. False when it does not fit any more. Then the copy is as it was
 * made.
 */
export async function carryOver(copy: Copy, commit: string): Promise<boolean> {
  const git = writerIn(copy.folder);
  try {
    await git(["cherry-pick", "--no-commit", commit]);
    return true;
  } catch {
    // intentionally ignored: the answer says it, and the worker hears that its earlier work is not there
    await git(["reset", "--quiet", "--hard", copy.base]);
    return false;
  }
}

/** `gitIn` has switched off the filters that the repository itself brings, so a file that needs one would be kept in a wrong form. */
async function mustNeedNoFilter(folder: string, files: readonly string[]): Promise<void> {
  const git = gitIn(folder);
  const settings = await git([
    ...["config", "--show-scope", "--includes", "--name-only", "-z"],
    ...["--get-regexp", "^filter\\..*\\.(clean|process)$"],
  ]).catch((error: unknown) => {
    // Git ends with 1 when there is no filter.
    if ((error as { code?: unknown }).code === 1) return "";
    throw error;
  });
  const parts = settings.split("\0");
  const filters = new Set(
    parts
      .filter((_, at) => at % 2 === 1 && parts[at - 1] === "command")
      .map((name) => name.slice("filter.".length, name.lastIndexOf("."))),
  );
  if (filters.size === 0) return;
  for (let at = 0; at < files.length; at += 500) {
    const asked = files.slice(at, at + 500);
    const told = (await git(["check-attr", "-z", "filter", "--", ...asked])).split("\0");
    for (let one = 0; one + 2 < told.length; one += 3) {
      const filter = told[one + 2] ?? "";
      if (filters.has(filter))
        throw new OrchestratorError(
          "ERR_STAGE",
          `${told[one]} needs the filter ${filter} of this repository, and no program of a repository is started here`,
        );
    }
  }
}

async function commitOf(git: GitRunner, tree: string, parent: string, work: Work): Promise<string> {
  const { card, run_id, title } = work;
  const line = title.replace(/\s+/gu, " ").trim() || card;
  const words = ["-m", line, "-m", `Part: ${card}\nRun: ${run_id}`];
  return (await git(["commit-tree", tree, "-p", parent, ...words])).trim();
}
