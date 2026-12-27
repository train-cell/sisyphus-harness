/**
 * The small files in which the plugin keeps what it has to know after a stop: one JSON value in each, in the folder of the plugin, for the
 * owner alone. A file is replaced as a whole, so a stop leaves the old one or the new one. A file that cannot be used (a half line, another
 * shape, or a folder, a link or a pipe in its place) never stops the channel: it is kept beside under another name, and its name is told.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename } from "node:path";
import { OwnerFileError, readPlain } from "./owner-only.ts";

/** The most bytes of such a file. What the plugin keeps is far below it. */
const MOST_BYTES = 16 * 1024 * 1024;

export interface Kept<T> {
  /** What the file holds, or undefined when there is no file or a damaged one. */
  readonly value: T | undefined;
  /** The name of the damaged file that was put beside, when there was one. */
  readonly damaged: string | undefined;
}

/** Reads such a file. `shape` gives the value that the plugin works with, or undefined for a value of another shape. */
export function readKept<T>(file: string, shape: (value: unknown) => T | undefined): Kept<T> {
  let text: string | null;
  try {
    text = readPlain(file, MOST_BYTES);
  } catch (error) {
    if (!(error instanceof OwnerFileError)) throw error;
    return { value: undefined, damaged: putBeside(file) };
  }
  if (text === null) return { value: undefined, damaged: undefined };
  let value: T | undefined;
  try {
    value = shape(JSON.parse(text));
  } catch (error) {
    // intentionally ignored: half a line is damage, and the file is put beside. Any other error is a mistake of ours.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return value === undefined ? { value, damaged: putBeside(file) } : { value, damaged: undefined };
}

/** Replaces such a file as a whole. When this returns, the new one is on the disk. */
export function writeKept(file: string, value: unknown): void {
  const temporary = `${file}.tmp`;
  // What a stop has left there has the rights of its own time, and the new file must not get them.
  rmSync(temporary, { force: true });
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    // It writes until all of it is there, or throws. One plain write may take only a part on a full disk and say so without an error.
    writeFileSync(descriptor, JSON.stringify(value));
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, file);
}

/**
 * One such file that is read again for each look and each change. Two parts of the channel, or a second process that takes over, then never
 * write back what they read long ago over what came since. A change is one write: a stop leaves it wholly done or not done.
 */
export class KeptFile<T> {
  readonly #file: string;
  readonly #shape: (value: unknown) => T | undefined;
  readonly #empty: T;
  /** The name of the last damaged file that was put beside. */
  damaged: string | undefined;

  constructor(file: string, shape: (value: unknown) => T | undefined, empty: T) {
    this.#file = file;
    this.#shape = shape;
    this.#empty = empty;
  }

  read(): T {
    const { value, damaged } = readKept(this.#file, this.#shape);
    if (damaged !== undefined) this.damaged = damaged;
    return value ?? this.#empty;
  }

  change(step: (now: T) => T): void {
    writeKept(this.#file, step(this.read()));
  }
}

/** Puts a damaged file beside under a name that no file has yet, so that none is ever written over, and gives that name. */
function putBeside(file: string): string {
  const stamp = Date.now();
  for (let n = 0; ; n += 1) {
    const beside = `${file}.damaged-${stamp}${n === 0 ? "" : `-${n}`}`;
    if (existsSync(beside)) continue;
    renameSync(file, beside);
    return basename(beside);
  }
}

/** True for a plain JSON object: neither null nor a list. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
