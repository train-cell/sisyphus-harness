/** A copy of the project for one run: a git worktree with a branch of its own, beside the project (plan §1.4, H12 `--mode worktree`). */
import { existsSync } from "node:fs";
import { gitIn } from "@harness/context";
import { BRAND } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { type FoundProject, projectAt } from "./project.ts";

type Env = Readonly<Record<string, string | undefined>>;

export interface Copy {
  readonly project: FoundProject;
  readonly branch: string;
  readonly folder: string;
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
  const words = ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--quiet", "-b", branch];
  try {
    await gitIn(ref.root)([...words, "--", folder, base]);
  } catch (error) {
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
