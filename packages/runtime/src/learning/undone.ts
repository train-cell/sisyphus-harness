/**
 * Finds the files whose change a person took back: the harness had changed a file, and now its content is the one from
 * before. The person needs no command of ours for it, an editor or git does it too.
 */
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import type { KernelClient } from "@harness/protocol";
import type { Act } from "./history.ts";
import { names } from "./judge.ts";

/** A change of a file, as the kernel has it. The digest before is null when there was no file. */
export interface FileChange {
  readonly target: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** The digest of a file now, null when there is none, and undefined when nobody can say it. */
export type DigestNow = (target: string) => Promise<string | null | undefined>;

/** Commands with which the harness itself may have brought the old content back. */
const BRINGS_BACK = /\bgit\s+(?:checkout|restore|reset|stash|revert|clean)\b/u;

export async function undoneIn(
  changes: readonly FileChange[],
  acts: readonly Act[],
  digestNow: DigestNow,
): Promise<string[]> {
  const commands = acts.filter((act) => act.kind === "command").map((act) => act.target);
  if (commands.some((command) => BRINGS_BACK.test(command))) return [];
  const undone: string[] = [];
  for (const target of new Set(changes.map((change) => change.target))) {
    const mine = changes.filter((change) => change.target === target);
    const first = mine[0]?.before;
    const last = mine.at(-1)?.after;
    // A command that names the file may have changed it afterwards.
    const isOpen = commands.some((command) => names(command, target));
    if (first === undefined || last == null || first === last || isOpen) continue;
    if ((await digestNow(target)) === first) undone.push(target);
  }
  return undone;
}

/** The confirmed file changes of a run, in their order. */
export async function changesOf(system: KernelClient, runId: string): Promise<FileChange[]> {
  const { effects } = await system.call("run.review", { run_id: runId });
  return effects
    .filter((effect) => effect.kind.toLowerCase() === "file_write" && effect.state === "confirmed")
    .map((effect) => ({
      target: effect.target,
      before: effect.before_sha256,
      after: effect.after_sha256,
    }));
}

const MAX_BYTES = 16 << 20;

/** Reads files of a project. A path or a link that leads out of it is not followed. */
export function digestsBelow(root: string): DigestNow {
  return async (target) => {
    // Without the project nobody can say what is in it. That is not the same as a file that is gone.
    const base = await realpath(root).catch(() => null); // intentionally ignored: null is the answer
    if (base === null) return undefined;
    try {
      const path = await realpath(join(base, target));
      if (!path.startsWith(base + sep)) return undefined;
      const file = await open(path, "r");
      try {
        const { size } = await file.stat();
        if (size > MAX_BYTES) return undefined;
        return createHash("sha256")
          .update(await file.readFile())
          .digest("hex");
      } finally {
        await file.close();
      }
    } catch (error) {
      // No file is an answer. A file that cannot be read is none.
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
    }
  };
}
