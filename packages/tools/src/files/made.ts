/**
 * The files that a run wrote. The record of the run names them, one effect for each write that has happened. The words of the model are no record,
 * and a command says nothing about the files that it writes.
 */
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { FILE_WRITE } from "../core/file-tools.ts";
import { ToolError } from "../errors.ts";
import { placeOf } from "./place.ts";

export interface MadeFile {
  /** In the project of the run, with `/`. */
  readonly path: string;
  /** `made`: there was no such file before the run wrote it. */
  readonly how: "made" | "changed";
  /** Its size as it is now. Null when there is no such file any more, or when its path leads out of the project by now. */
  readonly bytes: number | null;
}

export interface MadeFiles {
  readonly files: readonly MadeFile[];
  /** So many more were written, and nobody looked at them. */
  readonly more: number;
}

/** What the record of a run says about one write. */
export interface Written {
  readonly kind: string;
  readonly target: string;
  readonly before_sha256: string | null;
  readonly state: string;
}

const MOST_FILES = 500;

/** In the order in which the run wrote them first. */
export async function madeFiles(root: string, effects: readonly Written[]): Promise<MadeFiles> {
  const first = new Map<string, MadeFile["how"]>();
  for (const { kind, target, before_sha256, state } of effects) {
    if (kind !== FILE_WRITE || state !== "confirmed" || !isInside(target) || first.has(target))
      continue;
    first.set(target, before_sha256 === null ? "made" : "changed");
  }
  const shown = [...first].slice(0, MOST_FILES);
  const files = await Promise.all(
    shown.map(async ([path, how]) => ({ path, how, bytes: await sizeOf(root, path) })),
  );
  return { files, more: first.size - shown.length };
}

/** Only files of the project are looked at, whatever a record says. */
export const isInside = (path: string): boolean =>
  !isAbsolute(path) && !path.split(/[\\/]/).includes("..");

async function sizeOf(root: string, path: string): Promise<number | null> {
  try {
    const found = await stat((await placeOf(root, path)).absolute);
    return found.isFile() ? found.size : null;
  } catch (error) {
    // intentionally ignored: a file that has gone, or a way that leads out of the project, has no size here, and the answer says so
    if (error instanceof ToolError || (error as NodeJS.ErrnoException).code !== undefined)
      return null;
    throw error;
  }
}
