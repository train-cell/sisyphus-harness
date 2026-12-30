/** What a task has changed so far. */
import { gitIn, readGit } from "@harness/context";
import { type Changes, changesIn, readable } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import type { FileChange } from "../tui/changes.ts";
import { foundBy } from "./found.ts";

/** What the project has now that it did not have when the task began. */
export async function changedIn(
  system: Pick<KernelClient, "call">,
  { run_id, project, base_revision }: Pick<TaskContract, "run_id" | "project" | "base_revision">,
): Promise<Changes | null> {
  const own = await besideFound(system, run_id, project.root, base_revision ?? null);
  if (own !== null) {
    const { diffText } = await import("../tui/changes.ts");
    const isNew = ({ how }: FileChange) => how === "new";
    return {
      files: own.map(({ path }) => path),
      added: own.filter(isNew).map(({ path }) => path),
      diff: readable(
        own
          .filter((one) => !isNew(one))
          .map(diffText)
          .join("\n"),
      ),
    };
  }
  if (base_revision !== null && base_revision !== undefined)
    return changesIn(project.root, base_revision);
  const now = await readGit(gitIn(project.root));
  // Before the first commit there is nothing to compare with, but git knows which files are there.
  return now === null ? null : { files: now.changed, added: [], diff: "" };
}

/** The change of a task that has found files of an earlier one in its folder. Null: it has found none, so the commit is what it began with. */
export async function besideFound(
  system: Pick<KernelClient, "call">,
  run_id: string,
  root: string,
  base: string | null,
): Promise<readonly FileChange[] | null> {
  const found = await foundBy(system, run_id);
  if (found.size === 0) return null;
  const { Before } = await import("../tui/changes.ts");
  return Before.clean(root, base, undefined, found).changes([]);
}
