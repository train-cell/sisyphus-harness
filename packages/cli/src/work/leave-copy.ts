/**
 * What becomes of the copy of a task when the task is over (plan §8.3, H9). One in which nothing was changed goes with its branch: it says
 * nothing that the project does not say. Every other one stays until the person has looked at it.
 */
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { gitIn, readGit } from "@harness/context";
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { madeIn, placesOf } from "./bring.ts";
import { dropCopy, GIT_LIMIT_MS } from "./copy.ts";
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
  /** Something has run there that can write. Then a file that git ignores can be the work of the task. */
  readonly mayHaveWritten: boolean;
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
  // Somebody has gone on with the conversation already, and works there.
  const { openRuns } = await new SessionTrees(system).read(session_id);
  return openRuns.length === 0 && leaveCopy({ home: repo_root, folder }, around);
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
  return !around.mayHaveWritten || (await hasNoOwnFile(at, around)) ? state.head : null;
}

export interface Kept {
  readonly folder: string;
  readonly branch: string;
  /** Files with changes in no commit. */
  readonly changed: number;
  /** Commits that stand only on its branch. */
  readonly commits: number;
}

/** The copies of a project that are still there, and what is in each one that nothing else has. The newest one stands last, as git lists them. */
export async function copiesThere(home: string): Promise<readonly Kept[]> {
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
    kept.push({ folder, branch, changed: state.changed.length, commits: Number(count.trim()) });
  }
  return kept;
}

/** Whatever stands in the project, on another branch or on a server. */
const elsewhere = (branch: string): readonly string[] => [
  "--not",
  "HEAD",
  `--exclude=${branch}`,
  "--branches",
  "--remotes",
  "--tags",
];

/** Git takes a folder away with all that it ignores in it, so what the task has made there is looked for first. */
async function hasNoOwnFile({ home, folder }: AtHome, { appHome, env }: Around): Promise<boolean> {
  const words = ["--others", "--ignored", "--exclude-standard", "--directory", "-z"];
  const said = await gitIn(folder, { timeout: GIT_LIMIT_MS })(["ls-files", ...words]);
  const ignored = said.split("\0").filter((name) => name !== "");
  if (ignored.length === 0) return true;
  const { names } = await readCopies(appHome, home, env);
  const { places } = await placesOf(home, names);
  return (await madeIn(home, folder, places, ignored)).length === 0;
}
