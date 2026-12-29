/**
 * What becomes of the copy of a task when the task is over (plan §8.3, H9). One in which nothing was changed goes with its branch: it says
 * nothing that the project does not say. Every other one stays until the person has looked at it.
 */
import { existsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { gitIn, readGit } from "@harness/context";
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { madeIn, placesOf, TOOL_FOLDERS } from "./bring.ts";
import { dropCopy, GIT_LIMIT_MS, readyAt } from "./copy.ts";
import { type Env, readCopies } from "./copy-names.ts";

export interface AtHome {
  /** The project itself. */
  readonly home: string;
  /** Where the task has worked. */
  readonly folder: string;
}

interface Around {
  readonly appHome: string;
  readonly env: Env;
}

/** The branch of a copy that this program has made (`copyFor`), or null for every other folder. */
export function branchOfCopy({ home, folder }: AtHome): string | null {
  return dirname(folder) === `${home}-${BRAND.command}`
    ? `${BRAND.command}/${basename(folder)}`
    : null;
}

/** The same for the copy of a conversation in which nobody works now. */
export async function leaveCopyOf(
  system: KernelClient,
  { session_id, folder }: { readonly session_id: string; readonly folder: string },
  around: Around,
): Promise<boolean> {
  const { repo_root } = await system.call("ledger.session_get", { session_id });
  if (repo_root === null || branchOfCopy({ home: repo_root, folder }) === null) return false;
  // Somebody has gone on with the conversation already, or another one works in the same folder.
  const { openRuns } = await new SessionTrees(system).read(session_id);
  if (openRuns.length > 0 || (await isWorkedIn(system, folder))) return false;
  return leaveCopy({ home: repo_root, folder }, around);
}

/** The most that the kernel lists at once. With so many open runs nobody looks at each one, and the copy stays. */
const MOST_OPEN = 500;

async function isWorkedIn(system: KernelClient, folder: string): Promise<boolean> {
  const { runs } = await system.call("run.list", { open: true, limit: MOST_OPEN });
  if (runs.length === MOST_OPEN) return true;
  for (const { run_id } of runs) {
    const { root } = (await system.call("run.get", { run_id })).contract.project;
    if (root === folder || root.startsWith(`${folder}/`)) return true;
  }
  return false;
}

/** Whether the copy is gone now. When anything speaks against it, or nobody can say it, it stays. */
export async function leaveCopy(at: AtHome, around: Around): Promise<boolean> {
  const branch = branchOfCopy(at);
  if (branch === null || !existsSync(at.folder)) return false;
  // intentionally ignored: a copy about which git says nothing stays, and the task has its result already
  const head = await emptyAt(at, branch, around).catch(() => null);
  if (head === null) return false;
  // Without force: a file that somebody writes there at this moment keeps the folder.
  await dropCopy(at.home, { folder: at.folder, branch });
  if (existsSync(at.folder)) return false;
  // Git keeps a branch that the project of today does not contain, for example because the person has gone to another one meanwhile. This one
  // has no commit of its own, so it goes as long as it stands where it stood.
  const words = ["update-ref", "-d", `refs/heads/${branch}`, head];
  // intentionally ignored: it is gone already, or somebody has put a commit on it, and then it stays
  await gitIn(at.home, { timeout: GIT_LIMIT_MS })(words).catch(() => undefined);
  return true;
}

/**
 * The project itself, for a conversation whose copy has gone in this way. Null: the folder is there, or it is none of ours, or somebody else
 * has taken it away. Then its branch is still there, and with it perhaps some work.
 */
export async function homeOfGone(at: AtHome): Promise<string | null> {
  const branch = branchOfCopy(at);
  if (branch === null || existsSync(at.folder) || !existsSync(at.home)) return null;
  const words = ["for-each-ref", "--format=%(refname)", `refs/heads/${branch}`];
  const found = await gitIn(at.home, { timeout: GIT_LIMIT_MS })(words);
  return found.trim() === "" ? at.home : null;
}

/** Where a conversation goes on: in the folder of its last task, or in the project itself when its copy is gone in this way. */
export async function placeNow(
  system: Pick<KernelClient, "call">,
  { session_id, contract }: Pick<ContractTypes["Run"], "session_id" | "contract">,
): Promise<string> {
  const { root } = contract.project;
  const { repo_root } = await system.call("ledger.session_get", { session_id });
  return (repo_root === null ? null : await homeOfGone({ home: repo_root, folder: root })) ?? root;
}

/** The commit at which the copy stands when there is nothing of its own in it, else null. */
async function emptyAt(at: AtHome, branch: string, around: Around): Promise<string | null> {
  const state = await readGit(gitIn(at.folder, { timeout: GIT_LIMIT_MS }));
  // Somebody has gone to another branch there, or the folder has lost its git and another one above it answers.
  if (state?.head == null || state.branch !== branch) return null;
  if (state.changed.length > 0) return null;
  const git = gitIn(at.home, { timeout: GIT_LIMIT_MS });
  const own = await git(["rev-list", "--max-count=1", state.head, ...elsewhere(branch)]);
  if (own.trim() !== "") return null;
  return (await hasUnseen(at, around)) ? null : state.head;
}

export interface Kept {
  readonly folder: string;
  readonly branch: string;
  /** Files with changes in no commit. */
  readonly changed: number;
  /** Commits that stand only on its branch. */
  readonly commits: number;
  /** There is work in it of which `git status` says nothing. */
  readonly unseen: boolean;
}

/** The copies of a project that are still there, and what is in each one that nothing else has. The newest one stands last, as git lists them. */
export async function copiesThere(home: string, around: Around): Promise<readonly Kept[]> {
  const git = gitIn(home, { timeout: GIT_LIMIT_MS });
  const said = await git(["worktree", "list", "--porcelain", "-z"]);
  const folders = said.split("\0").flatMap((line) => /^worktree (.+)$/su.exec(line)?.[1] ?? []);
  const kept: Kept[] = [];
  for (const folder of folders) {
    const branch = branchOfCopy({ home, folder });
    if (branch === null || !existsSync(folder)) continue;
    const state = await readGit(gitIn(folder, { timeout: GIT_LIMIT_MS }));
    if (state?.head == null) continue;
    const count = await git(["rev-list", "--count", state.head, ...elsewhere(branch)]);
    const unseen = await hasUnseen({ home, folder }, around).catch(() => true); // intentionally ignored: what nobody can look through is not empty
    kept.push({
      ...{ folder, branch, unseen },
      ...{ changed: state.changed.length, commits: Number(count.trim()) },
    });
  }
  return kept;
}

/**
 * Whatever stands in the project, on another branch or on a server. The branches of the helpers of a task do not count: each begins where the
 * task stands then (`placeFor` in packages/orchestrator/src/stage/stage.ts), and the person is told only the name of the one of the task.
 */
const elsewhere = (branch: string): readonly string[] => [
  "--not",
  "HEAD",
  `--exclude=${branch}`,
  `--exclude=${branch}-*`,
  "--branches",
  "--remotes",
  "--tags",
];

/** What a tool keeps for itself in the folder that it fills, such as `node_modules`. Everything else in there can be a change of the person. */
const OF_TOOLS: ReadonlySet<string> = new Set([".cache", ".vite", ".vite-temp", "__pycache__"]);
const AT_ONCE = 64;

/**
 * Whether there is work of which `git status` says nothing. Git takes a folder away with all that it ignores in it, and with the changes of
 * a file that it was told not to look at.
 */
async function hasUnseen({ home, folder }: AtHome, { appHome, env }: Around): Promise<boolean> {
  const git = gitIn(folder, { timeout: GIT_LIMIT_MS });
  const tracked = (await git(["ls-files", "-v", "-z"])).split("\0");
  // A small letter: `--assume-unchanged`. `S`: `--skip-worktree`, and without a file only a checkout that does not have all of them.
  if (tracked.some((line) => /^[a-zS] /u.test(line) && existsSync(join(folder, line.slice(2)))))
    return true;
  const words = ["--others", "--ignored", "--exclude-standard", "--directory", "-z"];
  const said = await git(["ls-files", ...words]);
  const ignored = said.split("\0").filter((name) => name !== "");
  if (ignored.length === 0) return false;
  const since = await readyAt(folder);
  if (since !== null) return hasNewer(folder, ignored, since);
  const { names } = await readCopies(appHome, home, env);
  const { places } = await placesOf(home, names);
  return (await madeIn(home, folder, places, ignored)).length > 0;
}

/**
 * Whether one of these files and folders, or something in them, is newer than this moment. A folder counts too: one that was moved here has its
 * files as they were, and only the folder itself says that it is new.
 */
async function hasNewer(folder: string, names: readonly string[], since: number): Promise<boolean> {
  const left = names.map((name) => name.replace(/\/$/u, ""));
  while (left.length > 0) {
    const looked = left.splice(-AT_ONCE).map(async (name) => {
      const { ctimeMs, isFolder } = await seenAt(join(folder, name));
      if (!isFolder) return ctimeMs > since;
      const isOfTool = name.split("/").some((part) => TOOL_FOLDERS.includes(part));
      const inside = (await readdir(join(folder, name))).map((one) => `${name}/${one}`);
      const own = inside.filter((one) => isOfTool && OF_TOOLS.has(basename(one)));
      left.push(...inside.filter((one) => !own.includes(one)));
      if (ctimeMs <= since) return false;
      // A tool that begins to keep something there changes the folder as well, and goes on in what is its own.
      const kept = await Promise.all(own.map((one) => seenAt(join(folder, one))));
      return !kept.some((one) => one.ctimeMs >= ctimeMs);
    });
    if ((await Promise.all(looked)).includes(true)) return true;
  }
  return false;
}

async function seenAt(place: string): Promise<{ ctimeMs: number; isFolder: boolean }> {
  const seen = await lstat(place);
  return { ctimeMs: seen.ctimeMs, isFolder: seen.isDirectory() };
}
