/**
 * The worktree of a job (plan H9): a copy of the last commit in a folder of its own. The files, the index and the branches of the
 * person stay as they are. When the job ends, its changes are read out as one patch and the folder goes.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { CronError } from "./errors.ts";
import { cleanEnvironment } from "./worker.ts";

const run = promisify(execFile);
const GIT_DEADLINE_MS = 120_000;
/** A larger patch is not read into memory. The worktree then stays, and the person is told where it is. */
const MAX_PATCH_BYTES = 64 * 1024 * 1024;

/** No program of the repository starts, and nothing asks a question. */
const STILL = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export interface Worktree {
  readonly path: string;
  readonly revision: string;
}

export interface Changes {
  readonly files: number;
  /** Where the patch is kept. */
  readonly patch: string;
}

/** What the scheduler needs from worktrees. */
export type WorktreeKeeper = Pick<Worktrees, "open" | "close" | "pathOf">;

async function ask(
  folder: string,
  args: readonly string[],
  more: Readonly<Record<string, string>> = {},
): Promise<Buffer> {
  const { stdout } = await run("git", ["-C", folder, ...STILL, ...args], {
    encoding: "buffer",
    env: {
      ...cleanEnvironment(process.env),
      ...{ GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", ...more },
    },
    maxBuffer: MAX_PATCH_BYTES,
    timeout: GIT_DEADLINE_MS,
  });
  return stdout;
}

/** The filters, and what one of them, git-lfs, starts: a program for each file, and others on the way to a file that is missing. */
const FILTERS =
  "^(filter\\..*\\.(clean|smudge|process|required)|lfs\\..*\\.(clean|smudge|path)|core\\.(sshcommand|askpass)|credential\\.(.*\\.)?helper)$";

/**
 * What switches the filters off that the repository brings, as `gitIn` of `packages/context` does it for a run. The ones of the person go on,
 * unless the repository names a program that git-lfs would start for each file. When it names one on the way to a missing file, git-lfs fetches
 * nothing.
 */
async function withoutFilters(folder: string): Promise<Record<string, string>> {
  const asked = ["config", "--show-scope", "--includes", "--name-only", "-z"];
  const said = await ask(folder, [...asked, "--get-regexp", FILTERS]).catch((error: unknown) => {
    // Git ends with 1 when there is none, and with 128 outside of a repository, which the command itself says then.
    if ([1, 128].includes((error as { code?: unknown }).code as number)) return "";
    throw error;
  });
  const parts = said.toString("utf8").split("\0");
  const found = parts.flatMap((name, at) => (at % 2 === 1 ? [{ name, scope: parts[at - 1] }] : []));
  const own = found.filter(({ scope }) => scope === "local" || scope === "worktree");
  const isEach = own.some(({ name }) => /^lfs\..*\.(?:clean|smudge)$/u.test(name));
  const off = (isEach ? found : own).filter(({ name }) => name.startsWith("filter."));
  return Object.fromEntries([
    ...(own.some(({ name }) => !name.startsWith("filter.")) ? [["GIT_LFS_SKIP_SMUDGE", "1"]] : []),
    ["GIT_CONFIG_COUNT", `${off.length}`],
    ...off.flatMap(({ name }, at) => [
      [`GIT_CONFIG_KEY_${at}`, name],
      [`GIT_CONFIG_VALUE_${at}`, name.endsWith(".required") ? "false" : ""],
    ]),
  ]) as Record<string, string>;
}

async function git(folder: string, args: readonly string[]): Promise<Buffer> {
  try {
    return await ask(folder, args, await withoutFilters(folder));
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? "").trim();
    const why = said.split("\n").at(-1) || (error as Error).message;
    throw new CronError("ERR_CRON_WORKTREE", `git ${args[0]} did not work: ${why.slice(0, 300)}`);
  }
}

const line = async (folder: string, ...args: string[]): Promise<string> =>
  (await git(folder, args)).toString("utf8").trimEnd();

export class Worktrees {
  readonly #base: string;

  /**
   * `base` is a folder for these worktrees only. It must lie neither in the app home nor around it: the app home has the tokens and the
   * settings of every run, so the kernel refuses a run there (chunk M1.8).
   */
  constructor(base: string) {
    this.#base = base;
  }

  pathOf(execId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(execId)) {
      throw new CronError("ERR_CRON_WORKTREE", `"${execId}" is no name for a worktree`);
    }
    return join(this.#base, `cron-${execId}`);
  }

  async open(execId: string, root: string): Promise<Worktree> {
    const path = this.pathOf(execId);
    const revision = await line(root, "rev-parse", "--verify", "--end-of-options", "HEAD^{commit}");
    const part = await line(root, "rev-parse", "--show-prefix");
    await this.#remove(path, root);
    await mkdir(this.#base, { recursive: true, mode: 0o700 });
    await git(root, ["worktree", "add", "--quiet", "--detach", path, revision]);
    return { path: join(await realpath(path), part).replace(/\/$/, ""), revision };
  }

  /**
   * Reads the changes since `revision`, gives them to `keep`, and only then removes the worktree. When one of this does not work, the
   * worktree stays. Without changes, or without a worktree, the answer is null.
   */
  async close(
    execId: string,
    root: string,
    revision: string,
    keep: (patch: Buffer) => Promise<string>,
  ): Promise<Changes | null> {
    const path = this.pathOf(execId);
    if (!existsSync(path)) return null;
    await git(path, ["add", "--all"]);
    const since = ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames"];
    const patch = await git(path, [...since, "--binary", revision]);
    const names = await git(path, [...since, "--name-only", "-z", revision]);
    const files = names.toString("utf8").split("\0").length - 1;
    const kept = files > 0 ? { files, patch: await keep(patch) } : null;
    await this.#remove(path, root);
    return kept;
  }

  async #remove(path: string, root: string): Promise<void> {
    const known = await line(root, "worktree", "list", "--porcelain");
    const isThere = existsSync(path);
    const real = isThere ? await realpath(path) : path;
    if (known.split("\n").some((each) => each === `worktree ${real}`)) {
      // Twice: a worktree that somebody locked goes too, because it is ours.
      await git(root, ["worktree", "remove", "--force", "--force", real]);
    }
    await rm(path, { recursive: true, force: true });
  }
}
