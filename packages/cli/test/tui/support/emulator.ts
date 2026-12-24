/**
 * A terminal in memory: it obeys what a program writes and keeps what a person would see. It knows the two screens, the cursor, the modes
 * that a program has to give back, and signs with two columns and with none. It counts columns by itself, not with the code under test.
 */
const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PICTURE = /\p{Emoji_Presentation}|\ufe0f/u;
const NOTHING = /^[\p{M}\p{Cf}]+$/u;
/** The blocks of Unicode whose signs take two columns, first and last. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];

export function columnsOf(sign: string): number {
  if (NOTHING.test(sign)) return 0;
  const code = sign.codePointAt(0) ?? 0;
  if (PICTURE.test(sign)) return 2;
  return WIDE.some(([first, last]) => code >= first && code <= last) ? 2 : 1;
}

interface Page {
  rows: string[][];
  row: number;
  column: number;
}

/** Of a sign with two columns the second one is empty text. */
const EMPTY = " ";

export class Emulator {
  columns: number;
  rows: number;
  title = "";
  isCursorOn = true;
  /** Private modes that are on, for example `2004` for marked pastes. */
  readonly modes = new Set<string>();
  /** How many times the keyboard of Kitty was asked for and not given back. */
  keyboards = 0;
  modifyOtherKeys = false;
  isSynchronized = false;
  /** Everything that was written, letter by letter. */
  raw = "";
  #main: Page;
  #other: Page;
  #isOther = false;
  #open = "";

  constructor(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
    this.#main = this.#page();
    this.#other = this.#page();
  }

  get isAlternate(): boolean {
    return this.#isOther;
  }
  /** What a person sees now, one string for each row. */
  get lines(): string[] {
    return this.#now.rows.map((row) => row.join("").trimEnd());
  }
  get text(): string {
    return this.lines.join("\n");
  }
  get mainText(): string {
    return this.#main.rows.map((row) => row.join("").trimEnd()).join("\n");
  }
  get cursor(): { readonly row: number; readonly column: number } {
    return { row: this.#now.row, column: this.#now.column };
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    for (const page of [this.#main, this.#other]) {
      page.rows = Array.from({ length: rows }, (_, at) => {
        const row = (page.rows[at] ?? []).slice(0, columns);
        return [...row, ...Array.from({ length: columns - row.length }, () => EMPTY)];
      });
      page.row = Math.min(page.row, rows - 1);
      page.column = Math.min(page.column, columns - 1);
    }
  }

  write(text: string): void {
    this.raw += text;
    let rest = this.#open + text;
    this.#open = "";
    while (rest !== "") {
      const used = rest.startsWith("\u001b") ? this.#escape(rest) : this.#plain(rest);
      if (used === 0) {
        // The rest of this sequence is still on its way.
        this.#open = rest;
        return;
      }
      rest = rest.slice(used);
    }
  }

  get #now(): Page {
    return this.#isOther ? this.#other : this.#main;
  }

  #page(): Page {
    const rows = Array.from({ length: this.rows }, () => this.#empty());
    return { rows, row: 0, column: 0 };
  }

  #empty(): string[] {
    return Array.from({ length: this.columns }, () => EMPTY);
  }

  #plain(rest: string): number {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: text ends where a control sign comes
    const text = /^[^\u0000-\u001f\u007f]+/.exec(rest)?.[0];
    if (text === undefined) {
      this.#control(rest[0] ?? "");
      return 1;
    }
    for (const { segment } of letters.segment(text)) this.#put(segment);
    return text.length;
  }

  #control(sign: string): void {
    const page = this.#now;
    if (sign === "\r") page.column = 0;
    else if (sign === "\n") this.#down();
    else if (sign === "\b") page.column = Math.max(0, page.column - 1);
    else if (sign === "\t") page.column = Math.min(this.columns - 1, (page.column | 7) + 1);
  }

  #down(): void {
    const page = this.#now;
    if (page.row < this.rows - 1) page.row += 1;
    else {
      page.rows.shift();
      page.rows.push(this.#empty());
    }
  }

  #put(sign: string): void {
    const page = this.#now;
    const width = columnsOf(sign);
    if (width === 0) {
      const before = page.rows[page.row];
      if (before !== undefined && page.column > 0) before[page.column - 1] += sign;
      return;
    }
    if (page.column + width > this.columns) {
      if (this.modes.has("no-wrap")) page.column = this.columns - width;
      else {
        page.column = 0;
        this.#down();
      }
    }
    const row = page.rows[page.row] ?? [];
    row[page.column] = sign;
    if (width === 2) row[page.column + 1] = "";
    page.column += width;
  }

  /** How many letters the sequence has, or 0 when it is not whole yet. */
  #escape(rest: string): number {
    const kind = rest[1];
    if (kind === undefined) return 0;
    if (kind === "[") {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sign begins each sequence
      const found = /^\u001b\[([<=>?]?)([\d;:]*)([ -/]*)([@-~])/.exec(rest);
      if (found === null) return 0;
      const [all, mark = "", numbers = "", , end = ""] = found;
      this.#sequence(mark, numbers.split(";"), end);
      return all.length;
    }
    if ("]_P^".includes(kind)) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these end such a sequence
      const end = /\u0007|\u001b\\/.exec(rest);
      if (end === null) return 0;
      const text = rest.slice(2, end.index);
      if (kind === "]" && /^[02];/.test(text)) this.title = text.slice(2);
      return end.index + end[0].length;
    }
    return 2;
  }

  #sequence(mark: string, numbers: readonly string[], end: string): void {
    const page = this.#now;
    const [first = 0, second = 0] = numbers.map(Number);
    if (mark === "?" && (end === "h" || end === "l")) {
      for (const mode of numbers) this.#mode(mode, end === "h");
      return;
    }
    if (end === "u" && mark === ">") this.keyboards += 1;
    if (end === "u" && mark === "<") this.keyboards = Math.max(0, this.keyboards - (first || 1));
    if (end === "m" && mark === ">") this.modifyOtherKeys = second > 0;
    if (mark !== "") return;
    const by = first || 1;
    if (end === "H" || end === "f") {
      page.row = Math.min(this.rows, by) - 1;
      page.column = Math.min(this.columns, second || 1) - 1;
    } else if (end === "A") page.row = Math.max(0, page.row - by);
    else if (end === "B") page.row = Math.min(this.rows - 1, page.row + by);
    else if (end === "C") page.column = Math.min(this.columns - 1, page.column + by);
    else if (end === "D") page.column = Math.max(0, page.column - by);
    else if (end === "G") page.column = Math.min(this.columns, by) - 1;
    else if (end === "J") this.#clearPage(first);
    else if (end === "K") this.#clearLine(first);
  }

  #mode(mode: string, isOn: boolean): void {
    if (mode === "25") this.isCursorOn = isOn;
    else if (mode === "1049") {
      if (isOn && !this.#isOther) this.#other = this.#page();
      this.#isOther = isOn;
    } else if (mode === "2026") this.isSynchronized = isOn;
    else if (mode === "7") this.#set("no-wrap", !isOn);
    else this.#set(mode, isOn);
  }

  #set(mode: string, isOn: boolean): void {
    if (isOn) this.modes.add(mode);
    else this.modes.delete(mode);
  }

  #clearLine(how: number): void {
    const { rows, row, column } = this.#now;
    const line = rows[row] ?? [];
    const [from, to] =
      how === 0 ? [column, this.columns] : how === 1 ? [0, column + 1] : [0, this.columns];
    for (let at = from; at < to; at += 1) line[at] = EMPTY;
  }

  #clearPage(how: number): void {
    const page = this.#now;
    if (how >= 2) page.rows = page.rows.map(() => this.#empty());
    else {
      this.#clearLine(how);
      const isAfter = how === 0;
      page.rows = page.rows.map((row, at) =>
        (isAfter ? at > page.row : at < page.row) ? this.#empty() : row,
      );
    }
  }
}
