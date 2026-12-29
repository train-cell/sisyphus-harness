/** The conversation as lines. A block is drawn again only when it or the terminal is another one. */
import { type Component, Markdown, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Palette } from "../../show/palette.ts";
import { blockLines } from "../blocks.ts";
import { Diagrams } from "../diagram/diagram.ts";
import { fewAccents, onlyColors } from "../signs.ts";
import type { Theme } from "../theme.ts";
import type { Block, View } from "../view.ts";
import { markdownLook } from "./looks.ts";

const WITHIN = "  ";

export interface TranscriptOptions {
  readonly view: View;
  readonly theme: (width: number) => Theme;
  /** The first screen. The conversation goes on below it. */
  readonly start: (width: number) => readonly string[];
}

interface Drawn {
  readonly rev: number;
  readonly width: number;
  readonly opened: number;
  readonly details: string;
  readonly lines: readonly string[];
}

export class Transcript implements Component {
  readonly #options: TranscriptOptions;
  readonly #drawn = new Map<number, Drawn>();
  readonly #texts = new Map<number, Markdown>();
  readonly #diagrams = new Diagrams();
  /** The theme in which all of these are painted. */
  #painted: Palette | null = null;
  /** Files whose lines are open. */
  readonly #open = new Set<string>();
  /** Another number after each opening or closing. */
  #opened = 0;

  constructor(options: TranscriptOptions) {
    this.#options = options;
  }

  invalidate(): void {
    this.#drawn.clear();
    this.#texts.clear();
  }

  /** One file, or all of them: closed when they are open, and open otherwise. */
  toggle(path: string | null): void {
    const paths = path === null ? this.#options.view.files.map((file) => file.path) : [path];
    const areOpen = paths.every((one) => this.#open.has(one));
    for (const one of paths) {
      if (areOpen) this.#open.delete(one);
      else this.#open.add(one);
    }
    this.#opened += 1;
  }

  render(width: number): string[] {
    const { view, start } = this.#options;
    const lines = [...start(width)];
    // The last column is for the bar that shows where the person reads.
    const room = width - 1;
    let before: Block | null = null;
    // Other colors: everything is painted again.
    if (view.palette !== this.#painted) {
      this.#painted = view.palette;
      this.#drawn.clear();
      this.#texts.clear();
    }
    for (const block of view.blocks) {
      if (isApart(before, block) && lines.length > 0) lines.push("");
      lines.push(...this.#linesOf(block, room));
      before = block;
    }
    this.#forget();
    return lines;
  }

  #linesOf(block: Block, width: number): readonly string[] {
    const old = this.#drawn.get(block.id);
    const { rev } = block;
    const opened = block.kind === "changes" ? this.#opened : 0;
    const details = this.#options.view.details;
    if (old?.rev === rev && old.width === width && old.opened === opened && old.details === details)
      return old.lines;
    const lines = this.#draw(block, width);
    this.#drawn.set(block.id, { rev, width, opened, details, lines });
    return lines;
  }

  #draw(block: Block, width: number): readonly string[] {
    const theme = this.#options.theme(width);
    if (block.kind === "text") return this.#text(block.id, block.text, theme);
    if (block.kind === "page")
      return [
        `${theme.amber("▌")} ${theme.strong(block.title)}`,
        ...onlyColors(block.text)
          .trimEnd()
          .split("\n")
          .flatMap((line) => below(line, width)),
      ];
    return blockLines(block, theme, (path) => this.#open.has(path), this.#options.view.details);
  }

  /**
   * The words of the model. What is written while it speaks is read as Markdown each time, and a part of it stays the same. They stand two
   * columns further in: the first ones have the signs of calls, checks and results, and no words of a model may look like one of these.
   */
  #text(id: number, written: string, theme: Theme): readonly string[] {
    const room = Math.max(1, theme.width - WITHIN.length);
    const few = fewAccents(written);
    // Whoever wants to see more sees what the model wrote, and not what was made of it.
    const text = this.#options.view.details === "more" ? few : this.#diagrams.in(few, room);
    let known = this.#texts.get(id);
    if (known === undefined) {
      known = new Markdown(text, 0, 0, markdownLook(theme));
      this.#texts.set(id, known);
    } else known.setText(text);
    const lines = known.render(room);
    return lines.map((line) => `${WITHIN}${line}`.trimEnd());
  }

  /** Blocks that are not in the view any more. */
  #forget(): void {
    const { blocks } = this.#options.view;
    if (this.#drawn.size <= blocks.length) return;
    const ids = new Set(blocks.map(({ id }) => id));
    for (const id of this.#drawn.keys()) if (!ids.has(id)) this.#drawn.delete(id);
    for (const id of this.#texts.keys()) if (!ids.has(id)) this.#texts.delete(id);
  }
}

/** A long line of a table goes on below its own words and not below the names beside them. */
function below(line: string, width: number): string[] {
  const before = /^ */.exec(line)?.[0] ?? "";
  if (before.length > width / 2) return wrapTextWithAnsi(line, width);
  const words = wrapTextWithAnsi(line.slice(before.length), width - before.length);
  return words.map((part) => (part === "" ? "" : before + part));
}

/** Steps of one kind stand together, and everything else has a line of its own before it. */
const STEPS: ReadonlySet<Block["kind"]> = new Set(["call", "note", "check", "output"]);
const isApart = (before: Block | null, block: Block): boolean =>
  before === null || !STEPS.has(before.kind) || !STEPS.has(block.kind);
