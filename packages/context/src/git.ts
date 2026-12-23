/** The state of a git repository in one question, read only (plan 7.3, H6 `git_branch`, `git_head_sha`, `modified_files`). */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface GitState {
  /** Null when no branch is checked out. */
  readonly branch: string | null;
  /** Null before the first commit. */
  readonly head: string | null;
  /** Changed, new and deleted files, relative to the root of the repository, in the order of their names. */
  readonly changed: readonly string[];
}

/** Runs git with these arguments and returns what it writes. */
export type GitRunner = (args: readonly string[]) => Promise<string>;

const run = promisify(execFile);

/** Git in one folder. It takes no lock, and it starts no program that the settings of the repository name. */
export function gitIn(folder: string): GitRunner {
  return async (args) => {
    const { stdout } = await run(
      "git",
      ["-C", folder, "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args],
      { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }, maxBuffer: 64 << 20 },
    );
    return stdout;
  };
}

/** Null when the folder is no repository. Every other failure is thrown: a state that nobody read is not "no changes". */
export async function readGit(git: GitRunner): Promise<GitState | null> {
  let status: string;
  try {
    status = await git(["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"]);
  } catch (error) {
    if (String((error as { stderr?: unknown }).stderr).includes("not a git repository"))
      return null;
    throw error;
  }
  return parseStatus(status);
}

/** Reads `git status --porcelain=v2 --branch -z`. */
export function parseStatus(status: string): GitState {
  let branch: string | null = null;
  let head: string | null = null;
  const changed = new Set<string>();
  const records = status.split("\0");
  for (let at = 0; at < records.length; at += 1) {
    const record = records[at] ?? "";
    if (record.startsWith("# branch.oid ")) head = noneFor("(initial)", record.slice(13));
    else if (record.startsWith("# branch.head ")) branch = noneFor("(detached)", record.slice(14));
    else if (record.startsWith("? ")) changed.add(record.slice(2));
    else if (record.startsWith("1 ")) changed.add(after(record, 8));
    else if (record.startsWith("u ")) changed.add(after(record, 10));
    else if (record.startsWith("2 ")) {
      changed.add(after(record, 9));
      // The old name of a renamed file is a record of its own.
      at += 1;
      changed.add(records[at] ?? "");
    }
  }
  return { branch, head, changed: [...changed].filter((name) => name !== "").sort() };
}

const noneFor = (none: string, value: string) => (value === none ? null : value);

/** The rest of a record behind this many spaces. A name may have spaces itself. */
function after(record: string, spaces: number): string {
  let at = -1;
  for (let seen = 0; seen < spaces; seen += 1) at = record.indexOf(" ", at + 1);
  return record.slice(at + 1);
}
