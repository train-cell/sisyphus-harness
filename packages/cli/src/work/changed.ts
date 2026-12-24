/** What a task has changed so far. */
import { gitIn, readGit } from "@harness/context";
import { type Changes, changesIn } from "@harness/orchestrator";
import type { TaskContract } from "@harness/runtime";

/** What the project has now that it did not have when the task began. */
export async function changedIn({
  project,
  base_revision,
}: Pick<TaskContract, "project" | "base_revision">): Promise<Changes | null> {
  if (base_revision !== null && base_revision !== undefined)
    return changesIn(project.root, base_revision);
  const now = await readGit(gitIn(project.root));
  // Before the first commit there is nothing to compare with, but git knows which files are there.
  return now === null ? null : { files: now.changed, added: [], diff: "" };
}
