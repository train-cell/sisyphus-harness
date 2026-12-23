/**
 * Splits the bytes of the socket into lines (decision 0002, "Socket protocol"). A line is at most 4 MiB without its
 * newline. Lines are split on the byte 0x0A, so a multibyte letter cut by a read is joined before it is decoded.
 */
import { KernelError } from "./errors.ts";

export const MAX_LINE_BYTES = 4 << 20;

const NEWLINE = 0x0a;

export class LineSplitter {
  private pieces: Buffer[] = [];
  private pendingBytes = 0;

  /** The complete lines of the bytes so far. A line over the limit, even without its newline, is an error. */
  push(chunk: Buffer): Buffer[] {
    const lines: Buffer[] = [];
    let start = 0;
    for (let at = chunk.indexOf(NEWLINE, start); at >= 0; at = chunk.indexOf(NEWLINE, start)) {
      lines.push(this.complete(chunk.subarray(start, at)));
      start = at + 1;
    }
    const rest = chunk.subarray(start);
    if (rest.length > 0) {
      this.pieces.push(rest);
      this.pendingBytes += rest.length;
    }
    if (this.pendingBytes > MAX_LINE_BYTES) throw tooLarge();
    return lines;
  }

  /** Called when the connection ends: a half line is a lost connection. */
  end(): void {
    if (this.pendingBytes > 0) {
      throw new KernelError({
        code: "ERR_CONNECTION_LOST",
        message: "the connection ended in the middle of an answer",
        outcome: "unknown_outcome",
        details: { half_line: true },
      });
    }
  }

  private complete(piece: Buffer): Buffer {
    const line = this.pieces.length === 0 ? piece : Buffer.concat([...this.pieces, piece]);
    this.pieces = [];
    this.pendingBytes = 0;
    if (line.length > MAX_LINE_BYTES) throw tooLarge();
    return line;
  }
}

function tooLarge(): KernelError {
  return new KernelError({
    code: "ERR_ANSWER_TOO_LARGE",
    message: "the kernel sent an answer larger than 4 MiB; the connection is closed",
    outcome: "unknown_outcome",
    details: { limit_bytes: MAX_LINE_BYTES },
  });
}
