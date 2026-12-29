/**
 * The events of a workflow that a person has shown go after 24 hours at the latest (plan §9.2). A program that has them open does it by a
 * timer. Everybody else does it here: each command at its end, and the lasting program once in a while. Where nothing was ever recorded, that
 * is one look for a folder, and the runtime is not even loaded.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

export async function forgetOldRecordings(appHome: string): Promise<void> {
  if (!hasAny(join(appHome, "recordings"))) return;
  const { Recordings } = await import("@harness/runtime");
  const problems: unknown[] = [];
  const recordings = await Recordings.open(appHome, { onProblem: (error) => problems.push(error) });
  recordings.close();
  if (problems.length > 0) throw problems[0];
}

function hasAny(folder: string): boolean {
  try {
    return readdirSync(folder).some((name) => name.endsWith(".jsonl"));
  } catch {
    // intentionally ignored: no folder means that nothing was ever recorded
    return false;
  }
}
