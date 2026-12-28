/**
 * The hands that make a commit of a task (D164). They work outside of the sandbox, so nothing of the project may start here: no hook, no filter
 * that the repository names, no program for signing. What the person is asked about is looked at in a copy of the index with a place of its own
 * for new objects, and what is made afterwards has to have the same digest.
 */
import {
  access,
  constants,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { type GitRunner, gitIn } from "@harness/context";
import { isPrivateFile, withoutCredentials } from "@harness/importers";
import {
  type CommitHands,
  type CommitLook,
  type CommitPlan,
  oneLine,
  refusedCommit,
} from "@harness/tools";
import { realAt } from "../look-at.ts";

/** Lines that say who has written it. A commit has its author from git, and nobody else is one. */
export const NAMES_AUTHOR =
  /^\s*(?:(?:co-authored|signed-off|generated|created|written|assisted)[- ](?:by|with)\b|🤖)/iu;

const PATIENCE_MS = 60_000;
/** Before every command: no hook starts, and a name with a star is a name. */
const SAFE = [
  "--literal-pathspecs",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgSign=false",
];
/** Git asks these before a commit, and one of them can say no. */
const BEFORE = ["pre-commit", "prepare-commit-msg", "commit-msg", "reference-transaction"];
const AFTER = ["post-commit"];
/** The settings that name a program through which git sends a file on its way into the index. */
const FILTER_NAMES = "^filter\\..*\\.(clean|process)$";
/** A repository in a repository, and so on. Nobody has so many. */
const MOST_DEEP = 10;
/** Each of these files says that something has begun which a commit would end in its own way. */
const BEGUN: Readonly<Record<string, string>> = {
  MERGE_HEAD: "a merge",
  CHERRY_PICK_HEAD: "a cherry-pick",
  REVERT_HEAD: "a revert",
  "rebase-merge": "a rebase",
  "rebase-apply": "a rebase",
};

type More = Readonly<Record<string, string>>;

export class GitCommits implements CommitHands {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  #git(signal: AbortSignal, more: More = {}): GitRunner {
    const git = gitIn(this.#root, { signal, timeout: PATIENCE_MS, env: more });
    return (args) => git([...SAFE, ...args]);
  }

  async folderOf(
    place: string,
    folder: string | null,
    signal: AbortSignal,
  ): Promise<string | null> {
    const [root, there] = await Promise.all([
      realAt(this.#root),
      realAt(resolve(this.#root, folder ?? ".", place)),
    ]);
    if (root === null || there === null) return null;
    const inside = relative(root, there);
    if (inside === ".." || inside.startsWith(`..${sep}`)) return null;
    // A project can have another repository in it. For a project without git the look says that it has none.
    const [ours, theirs] = await Promise.all(
      [root, there].map((one) =>
        quiet(gitIn(one, { signal, timeout: PATIENCE_MS })(["rev-parse", "--show-toplevel"])),
      ),
    );
    return ours === theirs ? inside || "." : null;
  }

  async look(typed: CommitPlan, folder: string, signal: AbortSignal): Promise<CommitLook> {
    const git = this.#git(signal);
    const own = typed.message.split("\n").filter((line) => !NAMES_AUTHOR.test(line));
    const plan = { ...typed, message: own.join("\n").trim() };
    if (plan.message === "") throw refusedCommit("the words of the commit are empty");
    const branch = (await quiet(git(["symbolic-ref", "--quiet", "--short", "HEAD"])))?.trim();
    if (branch === undefined) {
      if ((await quiet(git(["rev-parse", "--git-dir"]))) === null)
        throw refusedCommit("this project has no git, so there is nothing to commit to");
      throw refusedCommit("no branch is checked out, so the commit would belong to none");
    }
    if (withoutCredentials(plan.message).lines.length > 0)
      throw refusedCommit("something in the words of the commit looks like a key");
    const notStarted = await this.#mayBegin(git);
    const head = (await quiet(git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])))?.trim();
    const moved = await quiet(
      git(["rev-list", "--count", "--walk-reflogs", `refs/heads/${branch}`]),
    );
    const moves = Number(moved ?? 0);
    const [index = "", objects = ""] = await Promise.all(
      ["index", "objects"].map(async (name) => (await git([...PATH, name])).trimEnd()),
    );
    const aside = await mkdtemp(join(tmpdir(), "commit-"));
    try {
      // Whatever git writes for the look lies here and goes again: a no leaves nothing behind.
      const more = {
        GIT_INDEX_FILE: join(aside, "index"),
        GIT_OBJECT_DIRECTORY: join(aside, "objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
      };
      await mkdir(more.GIT_OBJECT_DIRECTORY);
      await copied(index, more.GIT_INDEX_FILE);
      await this.#inside(signal, this.#root, "", 0);
      const there = this.#git(signal, more);
      const tree = await this.#staged(there, plan, folder);
      return {
        ...{ plan, folder, branch, head: head ?? null, moves, tree, notStarted },
        ...(await this.#changes(there, head ?? null, tree)),
      };
    } finally {
      await rm(aside, { recursive: true, force: true });
    }
  }

  async make(look: CommitLook, signal: AbortSignal): Promise<string> {
    const { plan, folder, branch, head, tree } = look;
    const git = this.#git(signal);
    const now = (await quiet(git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])))?.trim();
    const on = (await quiet(git(["symbolic-ref", "--quiet", "--short", "HEAD"])))?.trim();
    if (on !== branch || (now ?? null) !== head)
      throw refusedCommit(`${branch} has changed since the question, so nothing was committed`);
    await this.#inside(signal, this.#root, "", 0);
    if ((await this.#staged(git, plan, folder)) !== tree)
      throw refusedCommit(
        "the files have changed since the question, so nothing was committed. They are staged now, as git add leaves them",
      );
    const parent = head === null ? [] : ["-p", head];
    const id = (await git(["commit-tree", tree, ...parent, "-m", plan.message])).trim();
    const [title = ""] = plan.message.split("\n");
    // Only when the branch still is where it was: whoever has committed meanwhile loses nothing.
    const from = head ?? "0".repeat(id.length);
    const said = head === null ? "commit (initial)" : "commit";
    try {
      await git(["update-ref", "-m", `${said}: ${title}`, `refs/heads/${branch}`, id, from]);
    } catch (error) {
      throw refusedCommit(`${branch} was not moved, so nothing was committed: ${saidBy(error)}`);
    }
    return id;
  }

  /** The words of what stands against any commit here. Gives the programs that would run after one. */
  async #mayBegin(git: GitRunner): Promise<string[]> {
    for (const [name, what] of Object.entries(BEGUN))
      if (await isThere((await git([...PATH, name])).trimEnd()))
        throw refusedCommit(
          `${what} has begun in this project and is not finished. The user ends it at their own terminal`,
        );
    for (const name of ["user.name", "user.email"])
      if (!(await quiet(git(["config", "--get", name])))?.trim())
        throw refusedCommit(
          `git does not know whose commit it is. The user says it once at their own terminal: git config --global ${name} "…"`,
        );
    if ((await setting(git, "commit.gpgSign", "bool")) === "true")
      throw byHand("commits are signed here, and only the user can do that");
    if ((await quiet(git(["config", "--name-only", "--get-regexp", "^hook\\."]))) !== null)
      throw byHand(
        "this project looks at each commit with programs that stand in the settings of git",
      );
    const folder = await this.#hooks(git);
    const found = await readdir(folder).catch(() => [] as string[]); // intentionally ignored: no folder has no hook in it
    const runs = await Promise.all(
      [...BEFORE, ...AFTER].map(
        async (name) => found.includes(name) && (await canRun(join(folder, name))),
      ),
    );
    const there = [...BEFORE, ...AFTER].filter((_name, at) => runs[at]);
    const first = there.filter((name) => BEFORE.includes(name));
    if (first.length > 0)
      throw byHand(
        `this project looks at each commit with a program of its own (${first.join(", ")})`,
      );
    return there;
  }

  /** The folder of the hooks as the project has it, without what `SAFE` says about it. */
  async #hooks(git: GitRunner): Promise<string> {
    const named = await setting(git, "core.hooksPath", "path");
    if (named === undefined)
      return join((await git([...PATH, "objects"])).trimEnd(), "..", "hooks");
    const top = (await git(["rev-parse", "--show-toplevel"])).trimEnd();
    return resolve(top, named);
  }

  /**
   * `git add` looks into every repository that is a part of this one, with the settings of that one, and `gitIn` switches off the filters of the
   * project alone. So one whose own settings name a filter is for the person.
   */
  async #inside(signal: AbortSignal, root: string, name: string, depth: number): Promise<void> {
    const git = gitIn(root, { signal, timeout: PATIENCE_MS });
    if (name !== "") {
      const said = await quiet(
        git(["config", "--show-scope", "--name-only", "--get-regexp", FILTER_NAMES]),
      );
      if ((said ?? "").split("\n").some((line) => /^(?:local|worktree)\t/u.test(line)))
        throw byHand(
          `the repository in ${oneLine(name, 200)} names a program that git would start`,
        );
    }
    const listed = (await git(["ls-files", "--stage", "-z"])).split("\0");
    for (const line of listed) {
      if (!line.startsWith("160000 ")) continue;
      const path = line.slice(line.indexOf("\t") + 1);
      const inner = join(root, path);
      if (!(await isThere(join(inner, ".git")))) continue;
      const full = name === "" ? path : `${name}/${path}`;
      if (depth === MOST_DEEP) throw byHand(`${oneLine(full, 200)} lies in too many repositories`);
      await this.#inside(signal, inner, full, depth + 1);
    }
  }

  /** Does what the plan says to the index of `git`, and gives the digest of all of it. */
  async #staged(git: GitRunner, { adds }: CommitPlan, folder: string): Promise<string> {
    for (const one of adds) {
      const places =
        typeof one === "string" ? ["."] : one.map((place) => this.#within(place, folder));
      const how = one === "tracked" ? "--update" : "--all";
      try {
        await git(["add", how, "--", ...places]);
      } catch (error) {
        throw refusedCommit(`git add did not work: ${saidBy(error)}`);
      }
    }
    try {
      return (await git(["write-tree"])).trim();
    } catch (error) {
      throw refusedCommit(`what is staged cannot be committed: ${saidBy(error)}`);
    }
  }

  #within(place: string, folder: string): string {
    const from = resolve(this.#root, folder);
    const inside = relative(this.#root, resolve(from, place));
    if (inside === ".." || inside.startsWith(`..${sep}`))
      throw refusedCommit(`${oneLine(place, 200)} lies outside of the project`);
    return inside === "" ? "." : inside;
  }

  /** What the commit changes, when nothing in it speaks against it. */
  async #changes(
    git: GitRunner,
    head: string | null,
    tree: string,
  ): Promise<Pick<CommitLook, "files" | "reads" | "added" | "removed">> {
    const base = head ?? (await git(["hash-object", "-t", "tree", "/dev/null"])).trim();
    const diff = ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const parts = (await git([...diff, "--name-status", base, tree])).split("\0");
    const files = parts.flatMap((how, at) =>
      at % 2 === 0 && how !== "" ? [{ how, path: parts[at + 1] ?? "" }] : [],
    );
    if (files.length === 0)
      throw refusedCommit(
        "there is nothing to commit: nothing that this names is another one than in the last commit",
      );
    const kept = files.filter(({ how }) => how !== "D");
    const secret = kept.find(({ path }) => isPrivateFile(path));
    if (secret !== undefined)
      throw refusedCommit(
        `${oneLine(secret.path, 200)} has the name of a file with keys, so the harness commits it for nobody. Name the other files, or put it into .gitignore`,
      );
    await this.#filters(
      git,
      kept.map(({ path }) => path),
    );
    const [added, removed] = sizeIn(await git([...diff, "--numstat", base, tree]));
    const lines = [...diff.filter((word) => word !== "-z"), "-p", "-U0", "--no-color"];
    const patch = await git([...lines, base, tree]).catch((error: unknown) => {
      if ((error as { code?: unknown }).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
      throw byHand("this change is larger than 64 MB, and the harness looks for keys in all of it");
    });
    const named = keyIn(patch);
    if (named !== null)
      throw refusedCommit(
        `something in ${named} looks like a key, so the harness does not commit it`,
      );
    // The names count from the top of the repository, and the project can be a folder in it. What else is staged there was staged by the person.
    const prefix = (await git(["rev-parse", "--show-prefix"])).replace(/\n$/u, "");
    return {
      files: files.map(({ how, path }) => ({ how, path: oneLine(path, 300) })),
      reads: kept.flatMap(({ path }) =>
        path.startsWith(prefix) ? [join(this.#root, path.slice(prefix.length))] : [],
      ),
      added,
      removed,
    };
  }

  /** `gitIn` switches off the filters that the repository itself names. A file that needs one would be committed as it must not be. */
  async #filters(git: GitRunner, paths: readonly string[]): Promise<void> {
    const off = await quiet(
      git(["config", "--show-scope", "--name-only", "--get-regexp", FILTER_NAMES]),
    );
    const names = new Set(
      (off ?? "").split("\n").flatMap((line) => {
        const [scope, key = ""] = line.split("\t");
        return scope === "command" ? [key.replace(/^filter\.|\.[a-z]+$/gu, "")] : [];
      }),
    );
    if (names.size === 0) return;
    for (let at = 0; at < paths.length; at += 200) {
      const said = (
        await git(["check-attr", "-z", "filter", "--", ...paths.slice(at, at + 200)])
      ).split("\0");
      for (let one = 0; one + 2 < said.length; one += 3)
        if (names.has(said[one + 2] ?? ""))
          throw byHand(
            `${oneLine(said[one] ?? "", 200)} goes through a filter that this repository names`,
          );
    }
  }
}

const PATH = ["rev-parse", "--path-format=absolute", "--git-path"];

const byHand = (why: string) =>
  refusedCommit(
    `${why}. So this commit is for the user, at their own terminal. Give them the finished command, and do not try another way`,
  );

/** What the files of git say. `SAFE` sets the same names for this one command, and that does not count here. */
async function setting(git: GitRunner, name: string, type: string): Promise<string | undefined> {
  const said = await quiet(git(["config", "--show-scope", `--type=${type}`, "--get-all", name]));
  const lines = (said ?? "").split("\n").filter((line) => line !== "");
  const own = lines.filter((line) => !line.startsWith("command\t")).at(-1);
  return own?.slice(own.indexOf("\t") + 1);
}

/** What git writes, or null when it ends with an error. */
const quiet = (said: Promise<string>): Promise<string | null> => said.catch(() => null); // intentionally ignored: each caller says what a missing answer means

const isThere = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );
const canRun = (path: string): Promise<boolean> =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

/**
 * Git looks into a file again when it is not older than the index, because it can have changed in the same moment. A copy is newer than all of
 * them, and a change of the last second would then stay unseen. So the copy is as old as the whole second in which the index was written.
 */
async function copied(index: string, to: string): Promise<void> {
  try {
    const { mtimeMs } = await stat(index);
    await copyFile(index, to);
    const second = Math.floor(mtimeMs / 1_000);
    await utimes(to, second, second);
  } catch (error) {
    // Nothing was ever staged here.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

const saidBy = (error: unknown): string =>
  oneLine(String((error as { stderr?: unknown }).stderr || (error as Error).message), 400);

function sizeIn(numstat: string): [number, number] {
  let [added, removed] = [0, 0];
  for (const line of numstat.split("\0")) {
    const [more, less] = line.split("\t");
    added += Number(more) || 0;
    removed += Number(less) || 0;
  }
  return [added, removed];
}

/** The file of a patch in whose new lines something looks like a key, or null. */
function keyIn(patch: string): string | null {
  for (const part of patch.split(/^diff --git /mu).slice(1)) {
    const lines = part.split("\n");
    // Before the first place stands what git says about the file, and behind it a line can begin with anything.
    const from = lines.findIndex((line) => line.startsWith("@@ "));
    const head = from < 0 ? lines : lines.slice(0, from);
    const name = head.find((line) => line.startsWith("+++ b/"))?.slice(6) ?? "one of the files";
    const fresh = from < 0 ? [] : lines.slice(from).filter((line) => line.startsWith("+"));
    const text = fresh.map((line) => line.slice(1)).join("\n");
    if (withoutCredentials(text).lines.length > 0) return oneLine(name.replace(/\t$/u, ""), 200);
  }
  return null;
}
