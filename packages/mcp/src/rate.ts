/** What a server may write in one second (plan H4: "Test flood"). Messages have limits of their own; this is for the rest. */

const SECOND = 1_000;
/** Each message is one line, so this is far more than any server needs. Empty lines and comments count too. */
const LINES = 10_000;
/** On the other stream of a program, where it writes its log. */
const LOG_BYTES = 8 << 20;

/** Counts within the running second. */
export class PerSecond {
  readonly #most: number;
  #since = performance.now();
  #count = 0;

  constructor(most: number) {
    this.#most = most;
  }

  /** False when it is more than allowed. */
  add(amount: number): boolean {
    const now = performance.now();
    if (now - this.#since > SECOND) [this.#since, this.#count] = [now, 0];
    this.#count += amount;
    return this.#count <= this.#most;
  }
}

/** Takes each piece of a stream, and says why it is too much. */
export type Meter = (piece: Uint8Array) => string | null;

export function lineMeter(): Meter {
  const rate = new PerSecond(LINES);
  return (piece) =>
    rate.add(linesIn(piece)) ? null : `it sent more than ${LINES} lines in a second`;
}

export function logMeter(): Meter {
  const rate = new PerSecond(LOG_BYTES);
  return (piece) =>
    rate.add(piece.byteLength)
      ? null
      : `it wrote more than ${LOG_BYTES} bytes in a second on its other stream`;
}

function linesIn(piece: Uint8Array): number {
  let lines = 0;
  for (let at = piece.indexOf(10); at !== -1; at = piece.indexOf(10, at + 1)) lines += 1;
  return lines;
}
