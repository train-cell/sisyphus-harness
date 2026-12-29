/** What a command has from the system around it. Tests give their own. */
import { isUtf8 } from "node:buffer";
import { fstatSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import type { Parent } from "./daemon/wake-message.ts";
import { Interrupted, UsageError } from "./errors.ts";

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

/** Everything that a person sends through a pipe, for example a goal. A stop ends the wait: the other end may keep the pipe open for ever. */
export async function readAll(io: Io, limitBytes: number): Promise<Buffer | null> {
  const leave = () => void io.stdin.destroy(new Interrupted("nothing has changed"));
  if (io.interrupted.aborted) leave();
  io.interrupted.addEventListener("abort", leave, { once: true });
  try {
    return await wholeOf(io.stdin, limitBytes);
  } finally {
    io.interrupted.removeEventListener("abort", leave);
  }
}

/**
 * The words in a pipe or a file of the person. Signs of another alphabet table would all become question marks, and a task would begin with words
 * that nobody has written. `what` names where they came from.
 */
export function lettersIn(bytes: Buffer, what: string): string {
  if (isUtf8(bytes)) return bytes.toString("utf8");
  const mark = bytes.subarray(0, 2).toString("hex");
  const from = mark === "fffe" || mark === "feff" ? "UTF-16" : "ISO-8859-7";
  throw new UsageError(
    `${what} is not written in UTF-8, so its letters cannot be read, and nothing was begun. Make it UTF-8 first, for example an older Greek text or one of Windows: iconv -f ${from} -t UTF-8 OLD > NEW`,
  );
}

/**
 * Whether something waits in a pipe or a file at this program's own input that nobody has asked for. It is only looked at. A pipe says how much
 * it holds on some systems and nothing on others, so without a number a pipe counts where a person reads what is said.
 */
export function holdsUnread({ stdin, stderr }: Pick<Io, "stdin" | "stderr">): boolean {
  if (stdin !== process.stdin || stdin.isTTY === true) return false;
  try {
    const input = fstatSync(0);
    if (input.isFile() || input.isFIFO())
      return input.size > 0 || (input.isFIFO() && stderr.isTTY === true);
    return false;
  } catch {
    // intentionally ignored: an input that was closed holds nothing
    return false;
  }
}

/** What another part of this program sends and then closes. Null when it is too long. */
export async function wholeOf(stream: Readable, limitBytes: number): Promise<Buffer | null> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of stream) {
    const bytes = Buffer.from(piece as Buffer);
    size += bytes.length;
    if (size > limitBytes) return null;
    pieces.push(bytes);
  }
  return Buffer.concat(pieces);
}
