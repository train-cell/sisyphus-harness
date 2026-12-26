/** What a command has from the system around it. Tests give their own. */
import type { Readable, Writable } from "node:stream";
import type { Parent } from "./daemon/wake-message.ts";

export interface Io {
  readonly stdin: Readable & { readonly isTTY?: boolean };
  readonly stdout: Writable & { readonly isTTY?: boolean; readonly columns?: number };
  readonly stderr: Writable & { readonly isTTY?: boolean };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  /** Aborted at the first Ctrl-C. */
  readonly interrupted: AbortSignal;
  /**
   * Does what Ctrl-C does. While a question is open the terminal sends no signal: the key comes as a sign like every other one, and
   * whoever reads the keyboard passes it on.
   */
  readonly interrupt?: () => void;
  /** The program that has started this one as its child and can ask it something: the lasting program. */
  readonly parent?: Parent;
}

/** A person can be asked only when both ends are a terminal. Output into a file, or input from a pipe, has nobody. */
export const hasPerson = (io: Io): boolean =>
  io.stdin.isTTY === true && io.stderr.isTTY === true && io.env.CI === undefined;

/** Everything of a pipe, for example a goal. */
export async function readAll(io: Io, limitBytes: number): Promise<Buffer | null> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of io.stdin) {
    const bytes = Buffer.from(piece as Buffer);
    size += bytes.length;
    if (size > limitBytes) return null;
    pieces.push(bytes);
  }
  return Buffer.concat(pieces);
}
