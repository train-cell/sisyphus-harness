/**
 * A question of the model on the screen (plan §7.6): the words, the choices, and the keys for them. A number or an arrow marks a choice and Enter
 * gives it, so no single key answers by accident. Whatever else is typed goes into the line below, as an answer in own words.
 */
import type { Component } from "@earendil-works/pi-tui";
import type { AskedWords } from "@harness/tools";
import { broken } from "../../art/card.ts";
import { cells, fit } from "../../show/look.ts";
import { everySign } from "../../show/signs.ts";
import { type Key, SETTLE_MS } from "../answering.ts";
import type { Theme } from "../theme.ts";

export interface ChoiceBoxOptions {
  readonly asked: AskedWords;
  readonly theme: (width: number) => Theme;
  /** Lines that it may take. */
  readonly room: () => number;
  /** There are own words in the line below: the keys are for them. */
  readonly hasDraft: () => boolean;
}

/** `message`: the key belongs to the line below. `taken`: it did something here. */
export type Chosen = "message" | "taken" | { readonly choice: string };

export class ChoiceBox implements Component {
  /** When it was drawn for the first time. */
  drawnAt: number | null = null;
  /** The number that has marked a choice. When more is typed it was the first letter of own words. */
  released: string | null = null;
  readonly asked: AskedWords;
  readonly #options: ChoiceBoxOptions;
  #hint: string | null = null;
  #at = 0;
  #typed: string | null = null;
  #top = 0;
  #all = 0;
  #place = 1;
  /** The first and the last line of the marked choice. */
  #marked: readonly [number, number] = [0, 0];
  /** The marked choice is brought into sight with the next drawing. Whoever scrolls looks at something else. */
  #isFollowing = false;

  constructor(options: ChoiceBoxOptions) {
    this.#options = options;
    this.asked = options.asked;
  }

  invalidate(): void {
    // intentionally empty: nothing is kept that a new drawing could not use
  }

  take(key: Key): Chosen {
    const { choices } = this.asked;
    const typed = this.#typed;
    this.#typed = null;
    this.#hint = null;
    this.released = null;
    if (key.name === "pageUp" || key.name === "pageDown") {
      this.#scroll(key.name === "pageUp" ? -1 : 1);
      this.#typed = typed;
      return "taken";
    }
    if (this.#options.hasDraft() || choices.length === 0) return "message";
    if (key.name === "up" || key.name === "down") {
      this.#mark(this.#at + (key.name === "up" ? -1 : 1));
      return "taken";
    }
    if (key.name === "enter") {
      const choice = choices[this.#at];
      const isEarly = this.drawnAt === null || Date.now() - this.drawnAt < SETTLE_MS;
      if (isEarly) this.#hint = "read it first";
      return isEarly || choice === undefined ? "taken" : { choice };
    }
    const number = /^[1-9]$/u.test(key.text ?? "") ? Number(key.text) : 0;
    if (typed === null && number >= 1 && number <= choices.length) {
      this.#mark(number - 1);
      this.#typed = key.text;
      return "taken";
    }
    this.released = typed;
    return "message";
  }

  #mark(at: number): void {
    this.#at = Math.min(this.asked.choices.length - 1, Math.max(0, at));
    this.#isFollowing = true;
  }

  #scroll(pages: number): void {
    const last = Math.max(0, this.#all - this.#place);
    this.#top = Math.min(last, Math.max(0, this.#top + pages * Math.max(1, this.#place - 1)));
    this.#isFollowing = false;
  }

  render(width: number): string[] {
    const theme = this.#options.theme(width);
    const all = this.#lines(theme);
    const place = this.#options.room() - 1 - this.#foot(true, theme).length;
    this.#all = all.length;
    this.#place = Math.min(Math.max(1, place), all.length);
    if (this.#isFollowing) {
      const [first, last] = this.#marked;
      this.#top = Math.min(first, Math.max(this.#top, last - this.#place + 1));
    }
    this.#top = Math.max(0, Math.min(this.#top, all.length - this.#place));
    if (place >= 1) this.drawnAt ??= Date.now();
    const last = this.#top + this.#place;
    const isCut = all.length > this.#place;
    const where = isCut ? ` lines ${this.#top + 1}–${last} of ${all.length}` : "";
    const title = "── ? The model asks you ";
    const free = theme.width - cells(title) - cells(where);
    const head =
      free < 0 ? fit(title.trimEnd(), theme.width) : `${title}${"─".repeat(free)}${where}`;
    return [theme.amber(head), ...all.slice(this.#top, last), ...this.#foot(isCut, theme)];
  }

  #lines(theme: Theme): string[] {
    const { question, choices } = this.asked;
    const lines = broken(everySign(question), theme.width);
    for (const [at, choice] of choices.entries()) {
      const isMarked = at === this.#at;
      const first = lines.length;
      const rows = broken(everySign(choice), Math.max(1, theme.width - 5));
      for (const [row, text] of rows.entries()) {
        const before = row === 0 ? `${isMarked ? "›" : " "} ${at + 1}. ` : "     ";
        lines.push(isMarked ? theme.strong(before + text) : before + text);
      }
      if (isMarked) this.#marked = [first, lines.length - 1];
    }
    return lines;
  }

  #foot(isCut: boolean, theme: Theme): string[] {
    const { choices } = this.asked;
    const more = isCut ? " · PageDown more" : "";
    const keys =
      choices.length === 0
        ? `write and Enter answers · Esc no answer${more}`
        : this.#options.hasDraft()
          ? `Enter sends your own words · Esc no answer${more}`
          : `1–${choices.length} or ↑↓, then Enter · or write your own · Esc no answer${more}`;
    const words = this.#hint === null ? keys : `${this.#hint} · ${keys}`;
    return broken(words, theme.width).map((line) =>
      this.#hint === null ? theme.strong(line) : theme.warn(line),
    );
  }
}
