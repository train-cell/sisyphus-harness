/**
 * One terminal and two that write to it: the question that waits for a person, and what is told meanwhile, such as the events of the run. The
 * question stands whole and last. What comes goes above it, line by line, and the question is drawn again under it with what was typed so far.
 */
import { clearScreenDown, cursorTo, type Interface, moveCursor } from "node:readline";
import type { Writable } from "node:stream";

/** The question that is open at a terminal. A terminal is known by its standard error, because every question goes there. */
const OPEN = new WeakMap<Writable, OpenQuestion>();

export class OpenQuestion {
  readonly #screen: Writable;
  readonly #reader: Interface;
  /** The terminal cannot move its cursor, so what stands there cannot be taken away. */
  readonly #isDumb: boolean;
  /** By stream the beginning of a line that has no end yet. In pieces it would break the question, or be broken by it. */
  readonly #begun = new Map<Writable, string>();

  /** The reader has just written the question. */
  constructor(screen: Writable, reader: Interface, isDumb: boolean) {
    this.#screen = screen;
    this.#reader = reader;
    this.#isDumb = isDumb;
    OPEN.set(screen, this);
  }

  /** What is told while the question waits. */
  tell(stream: Writable, text: string): void {
    const all = (this.#begun.get(stream) ?? "") + text;
    const end = all.lastIndexOf("\n") + 1;
    this.#begun.set(stream, all.slice(end));
    if (end > 0) this.#above(() => stream.write(all.slice(0, end)));
  }

  /** The question is over, and its line has its end. */
  end(): void {
    if (OPEN.get(this.#screen) === this) OPEN.delete(this.#screen);
    for (const [stream, rest] of this.#begun) if (rest !== "") stream.write(rest);
    this.#begun.clear();
  }

  #above(write: () => void): void {
    const { line } = this.#reader;
    if (this.#isDumb) {
      this.#screen.write("\n");
      write();
      this.#screen.write(`${this.#reader.getPrompt()}${line}`);
      return;
    }
    const { rows } = this.#reader.getCursorPos();
    moveCursor(this.#screen, 0, -rows);
    cursorTo(this.#screen, 0);
    clearScreenDown(this.#screen);
    write();
    // The reader goes up as many rows as its question had before it draws it again.
    this.#screen.write("\n".repeat(rows));
    this.#reader.prompt(true);
  }
}

/** Writes to a stream of the program. When it is at the terminal where a question waits, the question stays whole and last. */
export function tellAt(screen: Writable, stream: Writable & { isTTY?: boolean }, text: string) {
  const open = OPEN.get(screen);
  if (open === undefined || stream.isTTY !== true) stream.write(text);
  else open.tell(stream, text);
}
