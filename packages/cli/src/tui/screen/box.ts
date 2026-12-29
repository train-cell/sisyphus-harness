/** The question on the screen: the whole effect, scrolled where it is longer than its place, and the keys that answer it (plan H13). */
import type { Component } from "@earendil-works/pi-tui";
import { broken, rowLines } from "../../art/card.ts";
import { cells, fit } from "../../show/look.ts";
import { changesLines } from "../blocks.ts";
import type { Shown } from "../question.ts";
import type { Theme } from "../theme.ts";

export interface BoxOptions {
  readonly shown: Shown;
  readonly theme: (width: number) => Theme;
  /** Lines that it may take. */
  readonly room: () => number;
  /** Words in the line below that are not sent yet: the keys are for them. */
  readonly hasDraft: () => boolean;
}

export class QuestionBox implements Component {
  /** One sentence for the person, until the next key. */
  hint: string | null = null;
  /** The keys are for the question, also when there are words in the line. */
  isFront = false;
  /** When it was drawn for the first time. */
  drawnAt: number | null = null;
  readonly #options: BoxOptions;
  #isClose = false;
  #top = 0;
  /** From the last drawing: all lines, how many of them say the effect, and how many have a place. */
  #all = 0;
  #effect = 0;
  #place = 1;
  /** The last line that was on the screen. */
  #seen = 0;
  /** The window has no place for a single line of it. */
  #isHidden = false;

  constructor(options: BoxOptions) {
    this.#options = options;
  }

  invalidate(): void {
    // intentionally empty: nothing is kept that a new drawing could not use
  }

  /** Whether every line of the effect was on the screen. What a file would get may be longer than anybody reads here. */
  get isRead(): boolean {
    return !this.#isHidden && this.#seen >= this.#effect;
  }

  closer(): void {
    this.#isClose = !this.#isClose;
    this.#top = 0;
  }

  scroll(by: "up" | "down" | "pageUp" | "pageDown"): void {
    const page = Math.max(1, this.#place - 1);
    const lines = { up: -1, down: 1, pageUp: -page, pageDown: page }[by];
    const last = Math.max(0, this.#all - this.#place);
    this.#top = Math.min(last, Math.max(0, this.#top + lines));
    this.#seen = Math.max(this.#seen, this.#top + this.#place);
  }

  render(width: number): string[] {
    const theme = this.#options.theme(width);
    // The record is long and written for programs, so what would change stands above it.
    const [effect, record] = this.#rowLines(theme);
    const all = [...effect, ...this.#fileLines(theme), ...record];
    const place = this.#options.room() - 1 - this.#footer(true, theme).length;
    this.#isHidden = place < 1;
    // On another width the same lines are more or fewer, so what was seen is counted again.
    if (this.#all > 0 && all.length !== this.#all && !this.isRead) this.#seen = 0;
    this.#all = all.length;
    this.#effect = record.length === 0 ? effect.length : all.length;
    this.#place = Math.min(Math.max(1, place), all.length);
    this.#top = Math.min(this.#top, Math.max(0, all.length - this.#place));
    this.#seen = Math.max(this.#seen, this.#top + this.#place);
    const isCut = all.length > this.#place;
    const last = this.#top + this.#place;
    const where = isCut ? `lines ${this.#top + 1}–${last} of ${all.length}` : "";
    if (!this.#isHidden) this.drawnAt ??= Date.now();
    return [
      this.#edge(`? ${this.#options.shown.title ?? "May this happen once?"}`, where, theme),
      ...all.slice(this.#top, last),
      ...this.#footer(isCut && last < all.length, theme),
    ];
  }

  /** The rows that always stand there, and those for whoever looks closer. */
  #rowLines(theme: Theme): readonly [string[], string[]] {
    const { shown } = this.#options;
    const now = Date.now();
    const rows = shown.rows(now, false);
    const more = this.#isClose ? shown.rows(now, true).slice(rows.length) : [];
    return [rowLines(rows, theme.width, theme), rowLines(more, theme.width, theme)];
  }

  #fileLines(theme: Theme): string[] {
    const { change, others = [], text } = this.#options.shown;
    if (change !== null) return changesLines([change, ...others], theme, () => true);
    if (text === null) return [];
    return text.split("\n").flatMap((line) => broken(line, theme.width));
  }

  #edge(title: string, end: string, theme: Theme): string {
    const words = `── ${title} `;
    const last = end === "" ? "" : ` ${end}`;
    const free = theme.width - cells(words) - cells(last);
    if (free < 0) return theme.amber(fit(words.trimEnd(), theme.width));
    return theme.amber(`${words}${"─".repeat(free)}${last}`);
  }

  #footer(hasMore: boolean, theme: Theme): string[] {
    const isBehind = this.#options.hasDraft() && !this.isFront;
    const more = hasMore ? (theme.width < 60 ? " · ↓" : " · ↓ PageDown more") : "";
    const keys = isBehind
      ? "Tab, then answer: the keys write below"
      : `y yes · n no · ${this.#options.shown.always === undefined ? "" : "a always · "}l look closer${more}`;
    const words = this.hint === null ? keys : `${this.hint} · ${keys}`;
    return broken(words, theme.width).map((line) =>
      this.hint === null ? theme.strong(line) : theme.warn(line),
    );
  }
}
