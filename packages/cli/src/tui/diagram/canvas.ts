/**
 * Lines and words on squares. A line belongs to somebody, and two lines of different owners never touch: they cross, and there the one that goes
 * the way of the drawing stays whole, or the drawing is given up. So whoever follows a line comes to the right end, or sees no drawing at all.
 */
import { cells, lettersOf } from "../../show/look.ts";

/** Another try, or the text as it was written. */
export class NoRoom extends Error {}

export const UP = 1;
export const DOWN = 2;
export const LEFT = 4;
export const RIGHT = 8;
/** By the sides to which a line goes on. */
const SIGNS = [" ", "│", "│", "│", "─", "┘", "┐", "┤", "─", "└", "┌", "├", "─", "┴", "┬", "┼"];
const UPRIGHT = UP | DOWN;
const LEVEL = LEFT | RIGHT;

interface Square {
  readonly owner: number | null;
  sides: number;
  /** A letter, a corner of a box, the head of an arrow. Empty: the second half of a wide letter. */
  readonly sign: string | null;
  readonly isDotted: boolean;
}

export class Canvas {
  readonly #squares = new Map<number, Square>();
  readonly #width: number;
  /** The way that stays whole where two lines cross. */
  readonly #whole: number;
  #height = 0;

  constructor(width: number, whole: "upright" | "level") {
    this.#width = width;
    this.#whole = whole === "upright" ? UPRIGHT : LEVEL;
  }

  /** A piece of a line that goes to these sides. */
  line(x: number, y: number, sides: number, owner: number, isDotted = false): void {
    const at = this.#at(x, y);
    const there = this.#squares.get(at);
    if (there === undefined) this.#squares.set(at, { owner, sides, sign: null, isDotted });
    else if (there.sign !== null) throw new NoRoom("a line would go through a word");
    else if (there.owner === owner) there.sides |= sides;
    else {
      const isCrossing =
        (there.sides === UPRIGHT && sides === LEVEL) ||
        (there.sides === LEVEL && sides === UPRIGHT);
      if (!isCrossing) throw new NoRoom("two lines would touch");
      if (sides === this.#whole) this.#squares.set(at, { owner, sides, sign: null, isDotted });
    }
  }

  /** Words, or a sign that stands for itself. Nothing else can be in their place. */
  write(x: number, y: number, text: string): void {
    let place = x;
    for (const letter of lettersOf(text, this.#width)) {
      for (let part = 0; part < cells(letter); part += 1) {
        const at = this.#at(place + part, y);
        if (this.#squares.has(at)) throw new NoRoom("something stands there");
        this.#squares.set(at, {
          ...{ owner: null, sides: 0, isDotted: false, sign: part === 0 ? letter : "" },
        });
      }
      place += cells(letter);
    }
  }

  lines(): string[] {
    return Array.from({ length: this.#height }, (_, y) => {
      let line = "";
      for (let x = 0; x < this.#width; x += 1)
        line += signOf(this.#squares.get(y * this.#width + x));
      return line.trimEnd();
    });
  }

  #at(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.#width) throw new NoRoom("it is too wide");
    this.#height = Math.max(this.#height, y + 1);
    return y * this.#width + x;
  }
}

function signOf(square: Square | undefined): string {
  if (square === undefined) return " ";
  if (square.sign !== null) return square.sign;
  const sign = SIGNS[square.sides] ?? " ";
  if (!square.isDotted) return sign;
  return sign === "│" ? "┆" : sign === "─" ? "┄" : sign;
}
