/**
 * The copies in which lessons are tried (D47). A copy of a try is nobody's work, so it goes with everything that the try has written in it. A
 * program that was killed could not do that, and the next one that looks after a lesson of this project does it.
 */
import { readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitIn, NO_HOOKS } from "@harness/context";
import { BRAND, type KernelClient } from "@harness/protocol";
import { newRunId } from "./begin.ts";
import { GIT_LIMIT_MS } from "./copy.ts";

const NAME = /^replay-[0-9a-f]{8}$/;
const PARTS = ".parts";

/** A name that only a try has. Whatever else stands beside the project is of the person and is not touched. */
export const trialName = (): string => `replay-${newRunId().slice(4, 12)}`;

const besideOf = (root: string): string => `${root}-${BRAND.command}`;
/** Beside the copy and outside of it, so that the copy stays the only thing that the run sees. */
export const partsOf = (root: string, name: string): string =>
  join(besideOf(root), `${name}${PARTS}`);

/**
 * Takes one try away: its copy, its parts, its place in git and its branch, and the folder around the copies when it was the last one.
 * A git that does not answer in time is ended, and the step is left: what is left goes with the next look.
 */
export async function dropTrial(
  root: string,
  name: string,
  limits: { readonly timeout?: number } = { timeout: GIT_LIMIT_MS },
): Promise<void> {
  if (!NAME.test(name)) throw new TypeError(`${name} is no name of a try`);
  const git = gitIn(root, limits);
  const folder = join(besideOf(root), name);
  const steps = [
    // Twice: a try that was killed while git made its copy has left it locked.
    () => git([...NO_HOOKS, "worktree", "remove", "--force", "--force", "--", folder]),
    () => rm(folder, { recursive: true, force: true }),
    () => rm(partsOf(root, name), { recursive: true, force: true }),
    () => git([...NO_HOOKS, "branch", "-D", "--", `${BRAND.command}/${name}`]),
    () => rmdir(dirname(folder)),
  ];
  // intentionally ignored: what is not there needs no taking away, and what cannot be taken away now goes with the next look
  for (const step of steps) await step().catch(() => undefined);
}

/** Takes away what killed tries have left. Only for whoever has the lock of this project's lessons, because then no try of it is at work. */
export async function sweepTrials(
  system: KernelClient,
  { project_id, root }: { readonly project_id: string; readonly root: string },
): Promise<void> {
  const names = new Set([...(await foldersOf(root)), ...(await branchesOf(root))]);
  for (const name of names) await dropTrial(root, name);
  const { runs } = await system.call("run.list", {
    ...{ project_id, origin_id: "replay", open: true, limit: 500 },
  });
  for (const { run_id } of runs)
    await system.call("run.cancel", { command_id: `${run_id}.swept`, run_id });
}

async function foldersOf(root: string): Promise<string[]> {
  // intentionally ignored: without the folder no copy was ever made
  const found = await readdir(besideOf(root)).catch(() => []);
  return found.map((name) => name.replace(/\.parts$/, "")).filter((name) => NAME.test(name));
}

/** The branches of tries that have no copy any more. One with a copy elsewhere is of another checkout of the same repository. */
async function branchesOf(root: string): Promise<string[]> {
  const heads = `refs/heads/${BRAND.command}/`;
  const words = ["for-each-ref", "--format=%(refname)%09%(worktreepath)", `${heads}replay-*`];
  // intentionally ignored: a project without git has no branches
  const listed = String(await gitIn(root, { timeout: GIT_LIMIT_MS })(words).catch(() => ""));
  return listed
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([ref = "", place]) => place === "" && NAME.test(ref.slice(heads.length)))
    .map(([ref = ""]) => ref.slice(heads.length));
}
