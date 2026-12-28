/**
 * The line for words with the keys of vim (vim.ts): it moves the cursor of the real editor and changes pieces of its text through its own keys.
 * It never sets the whole text, because the editor then forgets what was pasted and stands in the line as a mark only.
 */
import { decodePrintableKey, type Editor, matchesKey } from "@earendil-works/pi-tui";
import { restOn, type Taken, Vim } from "./vim.ts";

/** What a terminal sends for these keys. The editor knows them whatever the person has set. */
const KEYS = {
  ...{ left: "\u001b[D", right: "\u001b[C", up: "\u001b[A", down: "\u001b[B" },
  ...{ start: "\u0001", end: "\u0005", cut: "\u000b", back: "\u007f", undo: "\u001f" },
} as const;
const PASTE = "\u001b[200~";
/** With one of these an empty line becomes a command, a line for the shell, or words with a file. */
const BEGINS = /^[/!@]$/u;

export class VimLine {
  readonly #editor: Editor;
  readonly #vim = new Vim();
  #isWriting = true;
  /** The text before the words that are being written now. */
  #began = "";
  /** The texts before each change. The editor takes back sign by sign, and `u` one change. */
  readonly #before: string[] = [];

  constructor(editor: Editor) {
    this.#editor = editor;
    this.#began = editor.getText();
  }

  /** What the border says, or null while words are written. */
  get state(): string | null {
    return this.#isWriting ? null : `normal ${this.#vim.typed}`.trim();
  }

  /** A new line begins with writing. */
  begin(): void {
    this.#isWriting = true;
    this.#vim.drop();
    this.#before.length = 0;
    this.#began = this.#editor.getText();
  }

  /** False: Esc has nothing to do here, and means what it always means. */
  escape(): boolean {
    if (!this.#isWriting) return this.#vim.drop();
    this.#isWriting = false;
    const text = this.#editor.getText();
    if (text !== this.#began) this.#before.push(this.#began);
    const { col } = this.#editor.getCursor();
    if (col > 0) this.#editor.handleInput(KEYS.left);
    return true;
  }

  /** False: the key is for the editor. */
  take(data: string): boolean {
    if (this.#isWriting) return false;
    if (matchesKey(data, "enter")) {
      this.#isWriting = true;
      this.#editor.handleInput(data);
      this.begin();
      return true;
    }
    if (matchesKey(data, "tab")) return true;
    const typed = decodePrintableKey(data) ?? (/^\P{C}+$/u.test(data) ? data : null);
    const key = matchesKey(data, "backspace")
      ? "h"
      : typed === " " && this.#vim.typed === ""
        ? "l"
        : typed;
    const isOne = key !== null && [...new Intl.Segmenter().segment(key)].length === 1;
    const text = this.#editor.getText();
    if (key === null || !isOne || data.startsWith(PASTE)) {
      // An arrow, a key with Ctrl, or something that was not typed.
      this.#vim.drop();
      this.#editor.handleInput(data);
      if (this.#editor.getText() !== text) this.#before.push(text);
      this.#rest();
      return true;
    }
    if (text === "" && this.#vim.typed === "" && BEGINS.test(key)) {
      this.begin();
      return false;
    }
    this.#do(this.#vim.take(key, { text, at: this.#at() }), text);
    return true;
  }

  #do(taken: Taken, text: string): void {
    switch (taken.kind) {
      case "nothing":
        return;
      case "move":
        this.#go(taken.to);
        break;
      case "write":
        this.#go(taken.to);
        this.#isWriting = true;
        this.#began = text;
        return;
      case "change":
        this.#remove(taken.from, taken.to);
        if (taken.put !== "") this.#editor.insertTextAtCursor(taken.put);
        this.#go(taken.cursor);
        if (taken.isWriting) {
          this.#isWriting = true;
          this.#began = text;
          return;
        }
        if (this.#editor.getText() !== text) this.#before.push(text);
        break;
      case "undo":
        for (let left = taken.times; left > 0; left -= 1) this.#undo();
        break;
      case "sent":
        // The editor goes through them only from the first sign of the line.
        this.#go(0);
        if (taken.way === "after") this.#go(text.length);
        this.#editor.handleInput(taken.way === "before" ? KEYS.up : KEYS.down);
        break;
    }
    this.#rest();
  }

  #undo(): void {
    const goal = this.#before.pop();
    for (;;) {
      const text = this.#editor.getText();
      if (text === goal) return;
      this.#editor.handleInput(KEYS.undo);
      if (goal === undefined || this.#editor.getText() === text) return;
    }
  }

  #at(): number {
    const { line, col } = this.#editor.getCursor();
    const above = this.#editor.getLines().slice(0, line);
    return above.reduce((sum, { length }) => sum + length + 1, 0) + col;
  }

  #rest(): void {
    const at = this.#at();
    const to = restOn(this.#editor.getText(), at);
    if (to !== at) this.#go(to);
  }

  /** The cursor goes there by the keys that a person has for it. */
  #go(to: number): void {
    const above = this.#editor.getText().slice(0, to).split("\n");
    const wanted = { line: above.length - 1, col: above.at(-1)?.length ?? 0 };
    const press = (key: string): boolean => {
      const { line, col } = this.#editor.getCursor();
      this.#editor.handleInput(key);
      const now = this.#editor.getCursor();
      return now.line !== line || now.col !== col;
    };
    while (this.#editor.getCursor().line !== wanted.line) {
      const isAbove = this.#editor.getCursor().line > wanted.line;
      press(isAbove ? KEYS.start : KEYS.end);
      if (!press(isAbove ? KEYS.left : KEYS.right)) return;
    }
    const { col } = this.#editor.getCursor();
    const { length } = this.#editor.getLines()[wanted.line] ?? "";
    if (wanted.col < Math.abs(col - wanted.col)) press(KEYS.start);
    else if (length - wanted.col < Math.abs(col - wanted.col)) press(KEYS.end);
    while (this.#editor.getCursor().col < wanted.col) if (!press(KEYS.right)) return;
    while (this.#editor.getCursor().col > wanted.col) if (!press(KEYS.left)) return;
  }

  /** Takes a piece away: what goes to the end of a line in one step, and the rest sign by sign from its end. */
  #remove(from: number, to: number): void {
    this.#go(from);
    for (let left = to - from; left > 0; ) {
      const text = this.#editor.getText();
      const end = text.indexOf("\n", from);
      const rest = (end < 0 ? text.length : end) - from;
      const isWhole = rest === 0 || rest <= left;
      if (isWhole) this.#editor.handleInput(KEYS.cut);
      else {
        this.#go(from + left);
        while (this.#at() > from) this.#editor.handleInput(KEYS.back);
        return;
      }
      const gone = text.length - this.#editor.getText().length;
      if (gone === 0) return;
      left -= gone;
    }
  }
}
