/** What a command has printed, on its way to somebody who reads it. */
import { stripVTControlCharacters } from "node:util";
import { visible } from "../text.ts";

/** Without colors, and of a line that was written over again and again only what stood there at the end. */
export function readable(text: string): string {
  const lines = stripVTControlCharacters(text).replaceAll("\r\n", "\n").split("\n");
  return visible(lines.map((line) => line.slice(line.lastIndexOf("\r") + 1)).join("\n"));
}

/** A line that is longer goes out in pieces: a program that never ends one is shown too. */
const MOST_LINE = 16_384;

/** Gives the output of a command that still works to somebody who looks on: whole lines, each as it stands at its end. */
export class PrintedLines {
  readonly #tell: (lines: string) => void;
  #open = "";

  constructor(tell: (lines: string) => void) {
    this.#tell = tell;
  }

  add(piece: string): void {
    const text = this.#open + piece;
    const isLong = text.length - (text.lastIndexOf("\n") + 1) > MOST_LINE;
    const end = isLong ? text.length : text.lastIndexOf("\n") + 1;
    this.#open = text.slice(end);
    if (end > 0) this.#tell(readable(text.slice(0, end)));
  }

  /** The command has ended, and a last line without its end is a line too. */
  end(): void {
    const rest = this.#open;
    this.#open = "";
    if (rest !== "") this.#tell(readable(rest));
  }
}
