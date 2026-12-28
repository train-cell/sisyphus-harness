/** A bundle becomes a file of its owner: shown first, new, and never over a file that is there. `doctor --bundle` and `report` do the same. */
import { lstatSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { UsageError } from "../errors.ts";
import type { Bundle } from "./bundle.ts";

export function previewOf(target: string, bundle: Bundle, what: string): string {
  const left = bundle.redactions.map(({ what, count, why }) => `  ${count} ${what}: ${why}`);
  return [
    `${what}, as it would be written to ${target}:`,
    bundle.text.trimEnd(),
    "",
    "Taken out or left out before it is written:",
    ...(left.length === 0 ? ["  nothing"] : left),
  ].join("\n");
}

/** `typed` is the file as the person has named it. */
export function mustBeNew(target: string, typed: string): void {
  if (exists(target))
    throw new UsageError(`${typed} is there already: the bundle is never written over a file`);
  if (!isFolder(dirname(target))) throw new UsageError(`the folder of ${typed} is not there`);
}

/** Returns how many bytes it has. */
export function writeNew(target: string, typed: string, text: string): number {
  try {
    writeFileSync(target, text, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new UsageError(`${typed} came there meanwhile: nothing was written`);
    throw error;
  }
  return Buffer.byteLength(text);
}

/** The folder for what nobody has named a place for. Only its owner can look into it. */
export const ownFolder = (target: string): void => {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
};

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    // intentionally ignored: that nothing can be looked at there is the answer
    return false;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // intentionally ignored: what cannot be looked at is no folder to write in
    return false;
  }
}
