/**
 * The keys of vim for one text (f-more-2 §1): what a key means at a place, as a move or as a change of one piece. It touches no screen and no
 * editor. There is no visual mode, no `.` and no named register: the line for words is no file.
 */

export interface At {
  readonly text: string;
  /** Between two signs, as an index into the text. */
  readonly at: number;
}

export type Taken =
  /** No command, or the first part of one. */
  | { readonly kind: "nothing" }
  | { readonly kind: "move"; readonly to: number }
  /** From here on the keys are words again. */
  | { readonly kind: "write"; readonly to: number }
  | {
      readonly kind: "change";
      readonly from: number;
      readonly to: number;
      readonly put: string;
      /** Where the cursor stands in the text after it. */
      readonly cursor: number;
      readonly isWriting: boolean;
    }
  | { readonly kind: "undo"; readonly times: number }
  /** One message back or forward among those that were sent. */
  | { readonly kind: "sent"; readonly way: "before" | "after" };

const NOTHING: Taken = { kind: "nothing" };
/** Nobody means a million. */
const MOST_TIMES = 999;

/** The letters of a Greek keyboard stand at the same places. A person who writes Greek does not change the keyboard for a command. */
const GREEK = new Map(
  [..."αβψδεφγηιξκλμνοπρστθωςχυζ"].flatMap((greek, index): [string, string][] => {
    const latin = "abcdefghijklmnoprstuvwxyz"[index] ?? "";
    // Two keys have the same large letter, and it means the one that has it on every such keyboard.
    return greek === "ς"
      ? [[greek, latin]]
      : [
          [greek, latin],
          [greek.toUpperCase(), latin.toUpperCase()],
        ];
  }),
);

/** A picture, as `/paste` writes it, and as it stands in words that came back (`work/pasted.ts`). */
export const PICTURE = /\[picture \d+: \d+ × \d+(?: · [0-9a-f]{12})?\]/u;
/** The editor alone knows the text behind such a mark. */
const TEXT = /\[paste #\d+(?: (?:\+\d+ lines|\d+ chars))?\]/u;
/** What was pasted stands in the line as a mark. It is one sign. */
const MARK = new RegExp(`${TEXT.source}|${PICTURE.source}`, "gu");
const signs = new Intl.Segmenter();

/** Every place at which a sign begins, and the end. */
function stopsOf(text: string): readonly number[] {
  const marks = [...text.matchAll(MARK)].map(({ index, 0: mark }) => [index, index + mark.length]);
  const isInside = (at: number) => marks.some(([from = 0, to = 0]) => at > from && at < to);
  const stops = [...signs.segment(text)].map(({ index }) => index);
  return [...stops.filter((at) => !isInside(at)), text.length];
}

/** Where a cursor for commands rests: on a sign, and never behind the last one of its line. */
export const restOn = (text: string, at: number): number => new Text(text).on(at);

/** One text with its signs, its words and its lines. */
class Text {
  readonly text: string;
  /** The same without what stands in the marks, for whoever looks for a bracket. */
  readonly #plain: string;
  readonly #stops: readonly number[];

  constructor(text: string) {
    this.text = text;
    this.#plain = text.replace(MARK, (mark) => "x".repeat(mark.length));
    this.#stops = stopsOf(text);
  }

  next(at: number): number {
    return this.#stops.find((one) => one > at) ?? this.text.length;
  }
  prior(at: number): number {
    return this.#stops.findLast((one) => one < at) ?? 0;
  }
  sign(at: number): string {
    return this.text.slice(at, this.next(at));
  }
  /** The line around a place, without its end. */
  line(at: number): { readonly from: number; readonly to: number } {
    const end = this.text.indexOf("\n", at);
    return {
      from: at === 0 ? 0 : this.text.lastIndexOf("\n", at - 1) + 1,
      to: end < 0 ? this.text.length : end,
    };
  }
  /** The first sign of the line that is no blank. */
  first(at: number): number {
    const { from, to } = this.line(at);
    const blank = /^[^\S\n]*/u.exec(this.text.slice(from, to))?.[0].length ?? 0;
    return from + blank;
  }
  /** The place in a line, as far to the right as the line goes. */
  column(line: number, wide: number): number {
    const { from, to } = this.line(line);
    let at = from;
    for (let left = wide; left > 0 && at < to; left -= 1) at = this.next(at);
    return at;
  }
  wide(at: number): number {
    let wide = 0;
    for (let one = this.line(at).from; one < at; one = this.next(one)) wide += 1;
    return wide;
  }
  /** A cursor for commands stands on a sign, and never behind the last one. */
  on(at: number): number {
    const { from, to } = this.line(at);
    return at >= to && to > from ? this.prior(to) : at;
  }

  /** 0 for a blank, 1 for the signs of a word, 2 for the others. */
  #kind(at: number, isBig: boolean): number {
    const sign = this.sign(at);
    if (sign === "" || /^\s/u.test(sign)) return 0;
    return isBig || /^[\p{L}\p{N}\p{M}_]/u.test(sign) ? 1 : 2;
  }
  #isEmptyLine(at: number): boolean {
    return this.text[at] === "\n" && (at === 0 || this.text[at - 1] === "\n");
  }

  wordAfter(start: number, isBig: boolean): number {
    let at = start;
    const kind = this.#kind(at, isBig);
    if (kind !== 0)
      while (at < this.text.length && this.#kind(at, isBig) === kind) at = this.next(at);
    while (at < this.text.length && this.#kind(at, isBig) === 0) {
      if (at !== start && this.#isEmptyLine(at)) break;
      at = this.next(at);
    }
    return at;
  }
  wordEnd(start: number, isBig: boolean): number {
    let at = this.next(start);
    while (at < this.text.length && this.#kind(at, isBig) === 0) at = this.next(at);
    if (at >= this.text.length) return this.on(this.text.length);
    const kind = this.#kind(at, isBig);
    for (let after = this.next(at); after < this.text.length; after = this.next(after)) {
      if (this.#kind(after, isBig) !== kind) break;
      at = after;
    }
    return at;
  }
  /** Behind the word under the cursor, or behind the nth one from it. */
  wordsEnd(at: number, isBig: boolean, times: number): number {
    const kind = this.#kind(at, isBig);
    let to = at;
    while (to < this.text.length && this.#kind(to, isBig) === kind) to = this.next(to);
    for (let left = times - 1; left > 0; left -= 1)
      to = this.next(this.wordEnd(this.prior(to), isBig));
    return to;
  }
  wordBefore(start: number, isBig: boolean): number {
    let at = this.prior(start);
    while (at > 0 && this.#kind(at, isBig) === 0 && !this.#isEmptyLine(at)) at = this.prior(at);
    const kind = this.#kind(at, isBig);
    if (kind === 0) return at;
    while (at > 0 && this.#kind(this.prior(at), isBig) === kind) at = this.prior(at);
    return at;
  }

  /** The word under the cursor, or the blanks, and with `isAround` the blanks behind it or else before it. */
  word(at: number, isBig: boolean, isAround: boolean): Piece {
    const line = this.line(at);
    const grow = (start: number, kind: number): Piece => {
      let [from, to] = [start, start];
      while (from > line.from && this.#kind(this.prior(from), isBig) === kind)
        from = this.prior(from);
      while (to < line.to && this.#kind(to, isBig) === kind) to = this.next(to);
      return { from, to };
    };
    const kind = this.#kind(at, isBig);
    const own = grow(at, kind);
    if (!isAround) return own;
    if (own.to < line.to && (kind === 0 || this.#kind(own.to, isBig) === 0))
      return { from: own.from, to: grow(own.to, this.#kind(own.to, isBig)).to };
    if (own.from === line.from || this.#kind(this.prior(own.from), isBig) !== 0) return own;
    return { from: grow(this.prior(own.from), 0).from, to: own.to };
  }

  /** What stands between two of these signs in the line, or null. The cursor may also stand before them. */
  quoted(at: number, sign: string, isAround: boolean): Piece | null {
    const line = this.line(at);
    const places: number[] = [];
    for (let one = line.from; one < line.to; one = this.next(one))
      if (this.text[one] === sign && this.text[one - 1] !== "\\") places.push(one);
    for (let index = 0; index + 1 < places.length; index += 2) {
      const [from = 0, to = 0] = places.slice(index, index + 2);
      if (at > to) continue;
      if (!isAround) return { from: from + 1, to };
      const behind = /^[^\S\n]*/u.exec(this.text.slice(to + 1, line.to))?.[0].length ?? 0;
      return { from, to: to + 1 + behind };
    }
    return null;
  }

  /** What stands in the innermost pair around the cursor, or null. A bracket under the cursor is one of the pair. */
  within(at: number, [open = "", close = ""]: string, isAround: boolean): Piece | null {
    let depth = 0;
    let from = at;
    for (; from >= 0; from -= 1) {
      const sign = this.#plain[from];
      if (sign === close && from !== at) depth += 1;
      else if (sign === open && depth === 0) break;
      else if (sign === open) depth -= 1;
    }
    if (from < 0) return null;
    depth = 0;
    for (let to = from + 1; to < this.text.length; to += 1) {
      const sign = this.#plain[to];
      if (sign === open) depth += 1;
      else if (sign === close && depth === 0)
        return isAround ? { from, to: to + 1 } : { from: from + 1, to };
      else if (sign === close) depth -= 1;
    }
    return null;
  }

  /** The nth such sign in the line. `isBeside` stops one sign earlier. */
  find(at: number, find: Find, times: number, isAgain: boolean): number | null {
    const { sign, isBack, isBeside } = find;
    const { from, to } = this.line(at);
    let left = times;
    const step = (one: number) => (isBack ? this.prior(one) : this.next(one));
    // `;` after a `t` would stay before the sign that it has found, so it begins at it.
    const start = isBeside && isAgain && this.sign(step(at)) === sign ? step(at) : at;
    for (let one = start; ; ) {
      const next = step(one);
      if (next === one || next < from || next >= to) return null;
      one = next;
      if (this.sign(one) === sign) left -= 1;
      if (left === 0) return isBeside ? (isBack ? this.next(one) : this.prior(one)) : one;
    }
  }
}

interface Piece {
  readonly from: number;
  readonly to: number;
}
interface Find {
  readonly sign: string;
  readonly isBack: boolean;
  /** `t` and `T`: beside the sign and not on it. */
  readonly isBeside: boolean;
}
/** Where a move goes, and what of the way an operator takes. */
interface Move {
  readonly to: number;
  readonly takes: "up to it" | "with it" | "lines";
}
type Operator = "d" | "c" | "y";
/** Null: what was pasted stood in it, and only `u` brings that back. */
type Held = { readonly text: string; readonly isLines: boolean } | null;

const PAIRS: Readonly<Record<string, string>> = {
  ...{ "(": "()", ")": "()", b: "()", "[": "[]", "]": "[]" },
  ...{ "{": "{}", "}": "{}", B: "{}", "<": "<>", ">": "<>" },
};
/** One key that stands for an operator with a move. */
const SHORT: Readonly<Record<string, readonly [Operator, string]>> = {
  ...{ x: ["d", "l"], X: ["d", "h"], D: ["d", "$"], C: ["c", "$"] },
  ...{ s: ["c", "l"], S: ["c", "c"], Y: ["y", "y"] },
};

export class Vim {
  /** What was typed of a command that is not complete. */
  #typed = "";
  #held: Held = null;
  #find: Find | null = null;

  get typed(): string {
    return this.#typed;
  }

  /** Forgets the first part of a command. False: there was none. */
  drop(): boolean {
    const was = this.#typed !== "";
    this.#typed = "";
    return was;
  }

  take(key: string, seen: At): Taken {
    // A sign to look for, or to write, is what it is. Every other key is a place on the keyboard.
    this.#typed += /[fFtTr]$/u.test(this.#typed) ? key : (GREEK.get(key) ?? key);
    const found = this.#read(this.#typed, new Text(seen.text), seen.at);
    if (found === "more") return NOTHING;
    this.#typed = "";
    return found;
  }

  #read(typed: string, text: Text, at: number): Taken | "more" {
    const parts = /^([1-9]\d*)?(?:([dcy])([1-9]\d*)?)?(.*)$/su.exec(typed);
    const [, first, operator, second, rest = ""] = parts ?? [];
    if (rest === "") return "more";
    const isCounted = first !== undefined || second !== undefined;
    const times = Math.min(Number(first ?? 1) * Number(second ?? 1), MOST_TIMES);
    if (operator === undefined) return this.#alone(rest, text, at, times, isCounted);
    return this.#operate(operator as Operator, rest, text, at, times, isCounted);
  }

  #alone(key: string, text: Text, at: number, times: number, isCounted: boolean): Taken | "more" {
    const short = SHORT[key];
    if (short !== undefined) return this.#operate(short[0], short[1], text, at, times, isCounted);
    const line = text.line(at);
    const write = (to: number): Taken => ({ kind: "write", to });
    switch (key) {
      case "i":
        return write(at);
      case "a":
        return write(at < line.to ? text.next(at) : at);
      case "I":
        return write(text.first(at));
      case "A":
        return write(line.to);
      case "o":
        return change(line.to, line.to, "\n", line.to + 1, true);
      case "O":
        return change(line.from, line.from, "\n", line.from, true);
      case "u":
        return { kind: "undo", times };
      case "p":
      case "P":
        return this.#put(key === "p", text, at, times);
      case "J":
        return join(text, at, times);
      case "~":
        return otherCase(text, at, times);
      case "k":
        if (line.from === 0) return { kind: "sent", way: "before" };
        break;
      case "j":
        if (line.to === text.text.length) return { kind: "sent", way: "after" };
        break;
    }
    if (key === "r") return "more";
    if (key.startsWith("r")) return replace(text, at, times, key.slice(1));
    const move = this.#move(key, text, at, times, isCounted);
    if (move === "more") return move;
    return move === null ? NOTHING : { kind: "move", to: text.on(move.to) };
  }

  #move(
    key: string,
    text: Text,
    at: number,
    times: number,
    isCounted: boolean,
  ): Move | null | "more" {
    const line = text.line(at);
    const again = (step: (at: number) => number): number => {
      let to = at;
      for (let left = times; left > 0; left -= 1) to = step(to);
      return to;
    };
    const upTo = (to: number): Move => ({ to, takes: "up to it" });
    const down = (lines: number): Move => {
      let to = at;
      for (let left = Math.abs(lines); left > 0; left -= 1) {
        const { from, to: end } = text.line(to);
        if (lines > 0 && end < text.text.length) to = end + 1;
        if (lines < 0 && from > 0) to = from - 1;
      }
      return { to: text.column(to, text.wide(at)), takes: "lines" };
    };
    switch (key) {
      case "h":
        return upTo(
          Math.max(
            line.from,
            again((one) => text.prior(one)),
          ),
        );
      case "l":
        return upTo(
          Math.min(
            line.to,
            again((one) => text.next(one)),
          ),
        );
      case "0":
        return upTo(line.from);
      case "^":
        return upTo(text.first(at));
      case "$":
        return upTo(text.line(down(times - 1).to).to);
      case "w":
      case "W":
        return upTo(again((one) => text.wordAfter(one, key === "W")));
      case "b":
      case "B":
        return upTo(again((one) => text.wordBefore(one, key === "B")));
      case "e":
      case "E":
        return { to: again((one) => text.wordEnd(one, key === "E")), takes: "with it" };
      case "j":
        return down(times);
      case "k":
        return down(-times);
      case "g":
        return "more";
      case "gg":
      case "G": {
        const lines = text.text.split("\n");
        const wanted = isCounted ? times : key === "G" ? lines.length : 1;
        const place = lines.slice(0, Math.min(wanted, lines.length) - 1);
        return {
          to: text.first(place.join("\n").length + (place.length > 0 ? 1 : 0)),
          takes: "lines",
        };
      }
      case "f":
      case "F":
      case "t":
      case "T":
        return "more";
    }
    const [how = "", ...sign] = key;
    if ("fFtT".includes(how) && sign.length > 0)
      this.#find = {
        sign: sign.join(""),
        isBack: how === "F" || how === "T",
        isBeside: how === "t" || how === "T",
      };
    else if (key !== ";" && key !== ",") return null;
    if (this.#find === null) return null;
    const find = key === "," ? { ...this.#find, isBack: !this.#find.isBack } : this.#find;
    const to = text.find(at, find, times, key === ";" || key === ",");
    return to === null ? null : { to, takes: find.isBack ? "up to it" : "with it" };
  }

  #operate(
    operator: Operator,
    key: string,
    text: Text,
    at: number,
    times: number,
    isCounted: boolean,
  ): Taken | "more" {
    if (key === operator) return this.#lines(operator, text, at, text.line(at).to, times);
    if (/^[ia]$/u.test(key)) return "more";
    const [, how, what = ""] = /^([ia])(.)$/su.exec(key) ?? [];
    if (how !== undefined) {
      const piece = objectAt(text, at, what, how === "a");
      return piece === null ? NOTHING : this.#piece(operator, text, piece.from, piece.to);
    }
    const isWord = key === "w" || key === "W";
    // `cw` on a word leaves the blank behind it.
    if (operator === "c" && isWord && !/^\s?$/u.test(text.sign(at)))
      return this.#piece(operator, text, at, text.wordsEnd(at, key === "W", times));
    const move = this.#move(key, text, at, times, isCounted);
    if (move === "more") return move;
    if (move === null) return NOTHING;
    if (move.takes === "lines") {
      const [one, other] = move.to < at ? [move.to, at] : [at, move.to];
      if (/^[jk]$/u.test(key) && text.line(one).from === text.line(other).from) return NOTHING;
      return this.#lines(operator, text, one, text.line(other).to, 1);
    }
    let [one, other] = move.to < at ? [move.to, at] : [at, move.to];
    if (move.takes === "with it" && move.to >= at) other = text.next(other);
    // `dw` on the last word of a line takes the word and not the end of the line.
    const end = text.text.lastIndexOf("\n", other - 1);
    if (isWord && end > one && text.text.slice(end, other).trim() === "") other = end;
    return this.#piece(operator, text, one, other);
  }

  #piece(operator: Operator, text: Text, from: number, to: number): Taken {
    if (from === to && operator !== "c") return NOTHING;
    if (from !== to) this.#hold(text.text.slice(from, to), false);
    if (operator === "y") return { kind: "move", to: from };
    return change(from, to, "", from, operator === "c");
  }

  /** Whole lines, from the one at `from` to the one that ends at `end`, and with `times` as many below it. */
  #lines(operator: Operator, text: Text, at: number, end: number, times: number): Taken {
    const { from } = text.line(at);
    let to = end;
    for (let left = times - 1; left > 0 && to < text.text.length; left -= 1)
      to = text.line(to + 1).to;
    this.#hold(text.text.slice(from, to), true);
    if (operator === "y") return { kind: "move", to: at };
    if (operator === "c") return change(from, to, "", from, true);
    if (to < text.text.length) return change(from, to + 1, "", from, false);
    // The last lines go with the end of the one before them.
    const start = Math.max(0, from - 1);
    return change(start, to, "", from === 0 ? 0 : text.line(start).from, false);
  }

  #hold(piece: string, isLines: boolean): void {
    this.#held = TEXT.test(piece) ? null : { text: piece, isLines };
  }

  #put(isAfter: boolean, text: Text, at: number, times: number): Taken {
    if (this.#held === null) return NOTHING;
    const { isLines, text: piece } = this.#held;
    const line = text.line(at);
    if (isLines) {
      const lines = Array.from({ length: times }, () => piece).join("\n");
      return isAfter
        ? change(line.to, line.to, `\n${lines}`, line.to + 1, false)
        : change(line.from, line.from, `${lines}\n`, line.from, false);
    }
    const put = piece.repeat(times);
    const from = isAfter && at < line.to ? text.next(at) : at;
    const last = new Text(put).prior(put.length);
    return change(from, from, put, from + last, false);
  }
}

const change = (
  from: number,
  to: number,
  put: string,
  cursor: number,
  isWriting: boolean,
): Taken => ({ kind: "change", from, to, put, cursor, isWriting });

function objectAt(text: Text, at: number, what: string, isAround: boolean): Piece | null {
  if (what === "w" || what === "W") return text.word(at, what === "W", isAround);
  if (what === '"' || what === "'" || what === "`") return text.quoted(at, what, isAround);
  const pair = PAIRS[what];
  return pair === undefined ? null : text.within(at, pair, isAround);
}

/** As many signs become this one. When there are not so many in the line, nothing does. */
function replace(text: Text, at: number, times: number, sign: string): Taken {
  const { to: end } = text.line(at);
  let to = at;
  for (let left = times; left > 0; left -= 1) {
    if (to >= end) return NOTHING;
    to = text.next(to);
  }
  if (!/^\P{C}+$/u.test(sign)) return NOTHING;
  return change(at, to, sign.repeat(times), at + sign.length * (times - 1), false);
}

function otherCase(text: Text, at: number, times: number): Taken {
  const { to: end } = text.line(at);
  let to = at;
  for (let left = times; left > 0 && to < end; left -= 1) to = text.next(to);
  const piece = text.text.slice(at, to);
  if (piece === "" || piece.search(MARK) >= 0) return NOTHING;
  const put = [...piece]
    .map((sign) => (sign === sign.toLowerCase() ? sign.toUpperCase() : sign.toLowerCase()))
    .join("");
  return change(at, to, put, at + put.length, false);
}

/** The next line comes behind this one, with one blank between them. `3J` makes one line of three. */
function join(text: Text, at: number, times: number): Taken {
  const { to: from } = text.line(at);
  let to = from;
  let put = "";
  let cursor = from;
  for (let left = Math.max(1, times - 1); left > 0 && to < text.text.length; left -= 1) {
    const line = text.line(to + 1);
    const words = text.text.slice(line.from, line.to).trimStart();
    cursor = from + put.length;
    put += words === "" ? "" : ` ${words}`;
    to = line.to;
  }
  return to === from ? NOTHING : change(from, to, put, cursor, false);
}
