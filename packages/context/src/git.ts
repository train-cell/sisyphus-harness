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
/** How often a question is asked once more whose git somebody else has ended. */
const MOST_AGAIN = 3;
/** The commands here that write are begun once. */
const WRITES: readonly string[] = [
  ...["worktree", "branch", "add", "write-tree", "commit-tree", "update-ref"],
];

/** When git is ended before it has answered. */
export interface GitLimits {
  /** Nobody waits for the answer any more. */
  readonly signal?: AbortSignal;
  /** Milliseconds for each command. Without them a question has a minute, and a change as long as it takes. */
  readonly timeout?: number;
  /** Another index or another place for new objects, for whoever only wants to see what a change would be. */
  readonly env?: Readonly<Record<string, string>>;
}

/** A disk that is far away, or a settings file that nobody writes, can hold git for ever, and the task with it. */
const QUESTION_MS = 60_000;
/** The commands that change nothing. One that is not here may leave half a change when it is ended in the middle. */
const QUESTIONS: ReadonlySet<string> = new Set([
  ...["status", "diff", "log", "show", "config", "ls-files", "ls-tree", "cat-file"],
  ...["rev-parse", "rev-list", "merge-base", "for-each-ref", "check-ignore", "check-attr"],
]);

/**
 * The limits of this command: those that were given, and else those of its kind. A question is ended at once, as nobody can say that git hears a
 * friendly word. A change is asked to stop, so that git takes its locks away.
 */
export function limitsOf(
  args: readonly string[],
  given: GitLimits,
): GitLimits & { readonly killSignal?: "SIGKILL" } {
  return QUESTIONS.has(args[commandAt(args)] ?? "")
    ? { timeout: QUESTION_MS, killSignal: "SIGKILL", ...given }
    : given;
}

/** The place of the command. Before it stand `-c` and `-C` with their words, and options that are whole in themselves. */
function commandAt(args: readonly string[]): number {
  let at = 0;
  while (args[at]?.startsWith("-") === true) at += /^-c$/iu.test(args[at] ?? "") ? 2 : 1;
  return at;
}

/** Before a command that changes something: the hooks of a repository are programs too, and nobody has allowed them. */
export const NO_HOOKS: readonly string[] = ["-c", "core.hooksPath=/dev/null"];

/**
 * These look into a repository that is a part of this one, with the settings of that one and the programs in them. So only its commit is
 * compared, whatever this repository says about it. And when a file has a new time, `diff` writes the index, and a hook hears of that.
 */
const LOOK_INSIDE: ReadonlySet<string> = new Set(["diff", "status"]);
function notInside(args: readonly string[]): readonly string[] {
  const after = commandAt(args) + 1;
  return LOOK_INSIDE.has(args[after - 1] ?? "")
    ? [...NO_HOOKS, ...args.slice(0, after), "--ignore-submodules=dirty", ...args.slice(after)]
    : args;
}

/** Before every command. To say who has signed a commit, `log` and `show` start the program that the repository names for it. */
const STILL = ["core.fsmonitor=false", "log.showSignature=false", "core.quotePath=false"].flatMap(
  (one) => ["-c", one],
);

/**
 * Git in one folder. It takes no lock, fetches nothing, and starts no program that the settings of the repository name, and no hook at a look.
 * Whoever changes something says `NO_HOOKS` too.
 */
export function gitIn(folder: string, { env = {}, ...limits }: GitLimits = {}): GitRunner {
  const git = async (
    args: readonly string[],
    more: Readonly<Record<string, string>> = {},
    again = MOST_AGAIN,
  ): Promise<string> => {
    const own = limitsOf(args, limits);
    try {
      const { stdout } = await run("git", ["-C", folder, ...STILL, ...notInside(args)], {
        // A repository can say that a part of it lies elsewhere, and name the program that gets it.
        env: {
          ...outside(),
          ...{ GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C", ...env, ...more },
        },
        maxBuffer: 64 << 20,
        ...own,
      });
      return stdout;
    } catch (error) {
      const { killed, code, signal } = error as Record<"killed" | "code" | "signal", unknown>;
      // Ctrl-C goes to every program of the terminal, also when it was meant for the editor of the person that has the keyboard, and a task
      // beside it would end for it. Whoever wants this one to end says so with `limits.signal`.
      if (
        signal === "SIGINT" &&
        killed !== true &&
        again > 0 &&
        !args.some((word) => WRITES.includes(word))
      )
        return git(args, more, again - 1);
      // Ended by the time limit. The error itself only repeats the whole command.
      if (killed === true && code === null && own.timeout !== undefined)
        throw new Error(`git gave no answer within ${own.timeout / 1_000} s`);
      if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
        throw Object.assign(new Error("the answer of git is longer than 64 MB"), { code });
      throw error;
    }
  };
  return async (args) => git(args, withoutFilters(await git(FILTERS).catch(nothingSet)));
}

/**
 * The settings of the filters, each with the place where it is set. A filter is a program that `git status` starts. One of them, git-lfs, starts
 * further programs: for each file what `lfs.extension.NAME.clean` and `.smudge` name, and the others here on the way to a file that is missing.
 * `merge.NAME.driver` starts when two changes of a file are joined.
 */
const FILTERS = [
  "config",
  "--show-scope",
  "--includes",
  "--name-only",
  "-z",
  "--get-regexp",
].concat(
  "^(filter\\..*\\.(clean|smudge|process|required)|merge\\..*\\.driver|lfs\\..*\\.(clean|smudge|path)|core\\.(sshcommand|askpass)|credential\\.(.*\\.)?helper)$",
);

/** Git ends with 1 when there is none, and with 128 where there is no repository. The question itself says that then. */
function nothingSet(error: unknown): string {
  const { code } = error as { code?: unknown };
  if (code === 1 || code === 128) return "";
  throw error;
}

/** Joins the changes of a file as git itself does it for everybody who has not set up the program that the repository names. */
const PLAIN_MERGE = "git merge-file --marker-size=%L -- %A %O %B";

/**
 * Switches the filters off that the repository itself brings, by the environment, because their names may have any sign in
 * them. The ones that the user has set for every repository go on, else each file of theirs would look changed. But when the repository names
 * a program that git-lfs would start for each file, none goes on. When it names one on the way to a missing file, git-lfs fetches nothing.
 */
function withoutFilters(settings: string): Record<string, string> {
  const parts = settings.split("\0");
  const found = parts.flatMap((name, at) => (at % 2 === 1 ? [{ name, scope: parts[at - 1] }] : []));
  const own = found.filter(({ scope }) => scope === "local" || scope === "worktree");
  const off = own.some(({ name }) => /^lfs\..*\.(?:clean|smudge)$/u.test(name)) ? found : own;
  const joins = own.filter(({ name }) => name.startsWith("merge."));
  const values = [
    ...off
      .filter(({ name }) => name.startsWith("filter."))
      .map(({ name }) => [name, whenOff(name)]),
    ...joins.map(({ name }) => [name, PLAIN_MERGE]),
  ];
  // The person can have given settings in the same way.
  const theirs = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: `${theirs + values.length}` };
  if (own.some(({ name }) => !/^(?:filter|merge)\./u.test(name))) env.GIT_LFS_SKIP_SMUDGE = "1";
  for (const [at, [name = "", value = ""]] of values.entries()) {
    env[`GIT_CONFIG_KEY_${theirs + at}`] = name;
    env[`GIT_CONFIG_VALUE_${theirs + at}`] = value;
  }
  return env;
}

const whenOff = (name: string): string => (name.endsWith(".required") ? "false" : "");

/** The environment without what names another repository, for example inside of a hook of git. */
function outside(): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, ...more } = process.env;
  const { GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, ...env } = more;
  return env;
}

/** Null when the folder is no repository. Every other failure is thrown: a state that nobody read is not "no changes". */
export async function readGit(git: GitRunner): Promise<GitState | null> {
  let status: string;
  try {
    const how = ["--branch", "--untracked-files=all", "-z"];
    status = await git(["status", "--porcelain=v2", ...how]);
  } catch (error) {
    if (String((error as { stderr?: unknown }).stderr).includes("not a git repository"))
      return null;
    throw error;
  }
  return parseStatus(status);
}

/** A look is good for so long. The person may change a file at any time, and the next turn tells it. */
const MOMENT_MS = 1_000;

/**
 * One look at the repository for everybody who asks at the same moment: a turn needs its state for the news, for what a compaction must
 * keep and for the snapshot, and each look starts two programs.
 */
export class SharedLook {
  readonly #git: GitRunner;
  readonly #now: () => number;
  #last: { readonly at: number; readonly state: Promise<GitState | null> } | null = null;
  #running = 0;

  constructor(git: GitRunner, now: () => number = () => performance.now()) {
    this.#git = git;
    this.#now = now;
  }

  read(): Promise<GitState | null> {
    if (this.#last !== null && this.#now() - this.#last.at < MOMENT_MS) return this.#last.state;
    const look = { at: this.#now(), state: readGit(this.#git) };
    this.#last = look;
    this.#running += 1;
    void look.state.then(
      () => {
        this.#running -= 1;
      },
      // intentionally ignored: whoever asked gets the error, and the next one asks git again
      () => {
        this.#running -= 1;
        if (this.#last === look) this.#last = null;
      },
    );
    return look.state;
  }

  /** Begins to look, because somebody will ask soon. While another look still runs, that one is left to whoever asks. */
  ahead(): void {
    // intentionally ignored: whoever reads it gets the error
    if (this.#running === 0) this.read().catch(() => undefined);
  }

  /** Something has run that may have changed a file. */
  forget(): void {
    this.#last = null;
  }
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
