/** A copy of the project for one run: a git worktree with a branch of its own, beside the project (plan §1.4, H12 `--mode worktree`). */
import { existsSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { gitIn, NO_HOOKS } from "@harness/context";
import { BRAND } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { count } from "../show/look.ts";
import { type FoundProject, projectAt } from "./project.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** Git may take this long for one question or one removal. Past it, git is ended, and the error says so. */
export const GIT_LIMIT_MS = 30_000;
/** A copy checks out every file of the project, so its adding may take longer than a question. */
const COPY_LIMIT_MS = 5 * 60_000;

export interface Copy {
  readonly project: FoundProject;
  readonly branch: string;
  readonly folder: string;
}

/** What the copy of a project does not have, or null. */
export function leftOut({ changed }: Pick<FoundProject, "changed">): string | null {
  if (changed.length === 0) return null;
  const files = count(changed.length, "changed file is", "changed files are");
  return `${files} in no commit, so the copy does not have ${changed.length === 1 ? "it" : "them"}`;
}

/** `beside` is the project itself. `original` can be a copy of it, and then the new one begins with the commit of that copy. */
export async function copyFor(
  original: FoundProject,
  name: string,
  env: Env,
  beside = original.ref.root,
): Promise<Copy> {
  const { ref, base, isGit } = original;
  if (!isGit) throw new UsageError(`${ref.root} has no git, so it can have no copy with a branch`);
  if (base === null)
    throw new UsageError(`${ref.root} has no commit yet, so there is nothing to copy`);
  const folder = `${beside}-${BRAND.command}/${name}`;
  const branch = `${BRAND.command}/${name}`;
  if (existsSync(folder)) throw new UsageError(`${folder} is there already`);
  // Hooks of the repository are programs. Nobody has allowed them, and a copy needs none.
  const words = [...NO_HOOKS, "worktree", "add", "--quiet", "-b", branch];
  try {
    await gitIn(ref.root, { timeout: COPY_LIMIT_MS })([...words, "--", folder, base]);
  } catch (error) {
    // Git makes the branch first, so a copy that was cut off can leave it.
    await dropCopy(ref.root, { folder, branch });
    throw new UsageError(`git could not make the copy: ${messageOf(error)}`);
  }
  const copy = await projectAt(folder, env);
  // It is the same project: its sessions and what was learned about it belong together.
  return {
    project: {
      ...copy,
      ref: { ...copy.ref, project_id: ref.project_id, display_name: ref.display_name },
    },
    branch,
    folder,
  };
}

/**
 * Takes away a copy that no run has worked in, and the folder around the copies when it was the only one. Git does it without force, so a
 * copy with a change and a branch with a commit of its own stay.
 */
export async function dropCopy(
  root: string,
  { folder, branch }: Pick<Copy, "folder" | "branch">,
  limits: { readonly timeout?: number } = { timeout: GIT_LIMIT_MS },
): Promise<void> {
  const git = gitIn(root, limits);
  const steps = [
    () => git([...NO_HOOKS, "worktree", "remove", "--", folder]),
    () => git([...NO_HOOKS, "branch", "-d", "--", branch]),
    () => rmdir(dirname(folder)),
  ];
  // intentionally ignored: what is not there needs no taking away, and the reason why no run began is what the person has to read
  for (const step of steps) await step().catch(() => undefined);
}

/**
 * The same for a copy that got files and that nobody has worked in: what is in it is in the project too. The git of the project takes it
 * away, and does so only with a folder that it knows as a copy. A git that works inside of the folder would take the next repository above
 * it when this one is broken.
 */
export async function dropFilled(
  root: string,
  copy: Pick<Copy, "folder" | "branch">,
): Promise<void> {
  const remove = [...NO_HOOKS, "worktree", "remove", "--force", "--force", "--", copy.folder];
  // intentionally ignored: a copy that cannot go stays, and what went wrong first is what the person has to read
  await gitIn(root, { timeout: GIT_LIMIT_MS })(remove).catch(() => undefined);
  await dropCopy(root, copy);
}
