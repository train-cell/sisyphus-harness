/**
 * The diagrams of an answer as text: a flowchart or a sequence of Mermaid, in the width of the screen. Another kind, a form that is not known here
 * and one that does not fit stay as the model has written them, so nothing is ever left out of a drawing without a word.
 */
import { drawFlow } from "./flow-draw.ts";
import { readFlow } from "./flow-read.ts";
import { drawSequence, readSequence } from "./sequence.ts";

const MOST_LETTERS = 20_000;
/** The forms look at some signs of a line once for each other one of it, and nobody writes such a line by hand. */
const MOST_IN_LINE = 2_000;
/** So many drawings are kept, because an answer is read anew with each word that comes. */
const MOST_KEPT = 32;
/** The words between two fences are drawn two columns further in. */
const WITHIN = 2;
/** At the beginning of a line only: one in a list or in a quotation has less room than is known here. */
const FENCE = /^(`{3,}|~{3,})[ \t]*(\S*)[^`]*$/;

/** Null: it stays as it is written. */
export function diagramOf(source: string, width: number): readonly string[] | null {
  if (source.length > MOST_LETTERS || width < 1) return null;
  if (source.split("\n").some((line) => line.length > MOST_IN_LINE)) return null;
  const flow = readFlow(source);
  if (flow !== null) return drawFlow(flow, width);
  const sequence = readSequence(source);
  return sequence === null ? null : drawSequence(sequence, width);
}

export class Diagrams {
  readonly #kept = new Map<string, readonly string[] | null>();

  /** The text with its diagrams drawn, in the same fences. One that has no end yet is still being written. */
  in(text: string, width: number): string {
    if (!text.includes("mermaid")) return text;
    const lines = text.split("\n");
    const made: string[] = [];
    for (let at = 0; at < lines.length; at += 1) {
      const line = lines[at] ?? "";
      const [, fence = "", language = ""] = FENCE.exec(line) ?? [];
      made.push(line);
      if (fence === "") continue;
      const isEnd = new RegExp(`^ {0,3}[${fence[0] ?? ""}]{${fence.length},}[ \\t]*$`);
      const length = lines.slice(at + 1).findIndex((one) => isEnd.test(one));
      if (length < 0) return [...made, ...lines.slice(at + 1)].join("\n");
      const inside = lines.slice(at + 1, at + 1 + length);
      const drawn = language === "mermaid" ? this.#drawn(inside.join("\n"), width - WITHIN) : null;
      made.push(...(drawn ?? inside), lines[at + 1 + length] ?? "");
      at += length + 1;
    }
    return made.join("\n");
  }

  #drawn(source: string, width: number): readonly string[] | null {
    const name = `${width}\n${source}`;
    const known = this.#kept.get(name);
    if (known !== undefined) return known;
    const drawn = diagramOf(source, width);
    // Words of a diagram that look like the end of the fence would let the rest out of it.
    const lines = drawn?.some((line) => /^\s*(?:`{3}|~{3})/.test(line)) === true ? null : drawn;
    this.#kept.set(name, lines);
    const [oldest] = this.#kept.keys();
    if (this.#kept.size > MOST_KEPT && oldest !== undefined) this.#kept.delete(oldest);
    return lines;
  }
}
