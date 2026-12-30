/**
 * What a task finds in its folder that stands in no commit, when its conversation has worked there before. Without it nobody could tell the
 * change of the earlier task from its own: both are different from the commit. It stands in the record of the run right after its setup, so
 * every surface reads the same, also when the run has ended long ago.
 */
import type { GitState } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import {
  isSame,
  keptBytes,
  keptOf,
  look,
  type MaybeFile,
  partsOf,
  type RunStore,
} from "@harness/runtime";
import { eventsOf, firstOf } from "../runs.ts";

const FOUND = "files_found";
/** Of more files than this the rest is compared with the commit, as in the first task. */
const MOST_FILES = 500;
/** Of a longer file only the digest is kept: nobody is shown its lines either. */
const MOST_BYTES = 1 << 20;

interface FoundFile {
  readonly path: string;
  /** Null: the commit has the file, and it was deleted. "unseen": nobody can look at it, such as a repository inside of the project. */
  readonly was: MaybeFile | "unseen";
}

/** A file as the task has found it. */
export interface Found {
  /** Whether the file is still what it was then. */
  readonly isStill: (root: string) => Promise<boolean>;
  /** Its content, or null when there was no file. "not kept": only the digest is known. */
  readonly read: () => Promise<Buffer | null | "not kept">;
  readonly isProgram: boolean;
}

/** Writes it down. Nothing of the run has changed a file yet. `keeps`: the person wants copies of files (`--no-snapshots` says no). */
export async function noteFound(
  store: Pick<RunStore, "append" | "keep">,
  root: string,
  state: GitState | null,
  keeps: boolean,
): Promise<void> {
  const files: FoundFile[] = [];
  for (const path of state?.changed.slice(0, MOST_FILES) ?? []) {
    // intentionally ignored: it was there before the task, and that is all that anybody can say of it
    const seen = await look(root, path).catch(() => "unseen" as const);
    if (seen === "unseen") {
      files.push({ path, was: seen });
      continue;
    }
    const isKept = keeps && !isPrivateFile(path) && (seen?.state.bytes ?? 0) <= MOST_BYTES;
    files.push({ path, was: isKept ? await keptOf(store, seen) : (seen?.state ?? null) });
  }
  if (files.length === 0) return;
  for (const part of partsOf(files))
    await store.append({ type: "status", payload: { phase: FOUND, files: part } });
}

/** What the task of this run has found, by the paths. Empty: nothing, so the commit says what was there. */
export async function foundBy(
  system: Pick<KernelClient, "call">,
  run_id: string,
): Promise<ReadonlyMap<string, Found>> {
  const run = await system.call("run.get", { run_id });
  // Whoever takes a task over goes on with its change. An agent in a copy of its own has found nothing there.
  const { contract, run_id: first } = await firstOf(system, run);
  const found = new Map<string, Found>();
  if (contract.project.root !== run.contract.project.root) return found;
  let hasBegun = false;
  for await (const { payload } of eventsOf(system, first)) {
    const { phase, files } = payload as { phase?: unknown; files?: readonly FoundFile[] };
    if (phase === "setup") hasBegun = true;
    else if (phase === FOUND)
      for (const { path, was } of files ?? [])
        found.set(path, foundFile(system, contract.project.project_id, path, was));
    else if (hasBegun) break;
  }
  return found;
}

const foundFile = (
  system: Pick<KernelClient, "call">,
  project_id: string,
  path: string,
  was: FoundFile["was"],
): Found => ({
  isStill: async (root) => was === "unseen" || isSame(was, (await look(root, path))?.state ?? null),
  read: async () => {
    if (was === null) return null;
    if (was === "unseen" || was.content === undefined) return "not kept";
    return keptBytes(system, project_id, was.content);
  },
  isProgram: was !== null && was !== "unseen" && (was.mode & 0o100) !== 0,
});
