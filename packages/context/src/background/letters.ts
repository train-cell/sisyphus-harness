/**
 * The letters of an answer as triggers are compared with them. A piece of a stream may end anywhere: between two halves of an
 * emoji, inside `\u03b1`, or between a letter and its accent. So each reader remembers where it is.
 */

/** Takes one letter, and says whether it stands in something that the model only quotes. */
export type Take = (letter: string, isQuoted: boolean) => void;

export interface LetterReader {
  read(delta: string, take: Take): void;
}

/** Stands between two texts, so no phrase goes over from one into the other. */
export const BETWEEN = "\u0000";

/** Gives whole signs: the first half of a pair waits for the second. */
class WholeSigns {
  #half = "";

  *of(delta: string): Generator<string> {
    const text = this.#half + delta;
    const isOpen = /[\ud800-\udbff]$/.test(text);
    this.#half = isOpen ? text.slice(-1) : "";
    yield* isOpen ? text.slice(0, -1) : text;
  }
}

/** Small letters without accents, with one sigma. Stars only make letters bold. */
function plainLetters(sign: string): string {
  if (sign === "*") return "";
  if (sign >= "a" && sign <= "z") return sign;
  return sign.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("ς", "σ");
}

const CLOSES: Readonly<Record<string, string>> = { '"': '"', "“": "”", "„": "“", "«": "»" };
const isWordSign = (sign: string) => /[\p{L}\p{M}\p{N}_]/u.test(sign);

/** Words for people, with the signs of Markdown around what is quoted. */
export class ProseReader implements LetterReader {
  readonly #signs = new WholeSigns();
  #before = "\n";
  #isSpace = false;
  /** Nothing but spaces so far in this line. */
  #isLineStart = true;
  #isQuotedLine = false;
  #isInBlock = false;
  /** The signs that began the code in this line, or 0. */
  #code = 0;
  #closes = "";
  #ticks = 0;
  #ticksBeganLine = false;

  read(delta: string, take: Take): void {
    for (const sign of this.#signs.of(delta)) this.#sign(sign, take);
  }

  #sign(sign: string, take: Take): void {
    if (sign === "`") {
      if (this.#ticks === 0) this.#ticksBeganLine = this.#isLineStart;
      this.#ticks += 1;
    } else {
      this.#endTicks();
      if (sign === "\n") this.#newLine();
      else if (!this.#isInBlock && this.#code === 0) this.#quote(sign);
    }
    if (!/\s/.test(sign)) this.#isLineStart = false;
    this.#before = sign;
    this.#give(sign, take);
  }

  #give(sign: string, take: Take): void {
    const isQuoted = this.#isInBlock || this.#code > 0 || this.#closes !== "" || this.#isQuotedLine;
    if (/\s/.test(sign)) {
      if (!this.#isSpace) take(" ", isQuoted);
      this.#isSpace = true;
      return;
    }
    for (const letter of plainLetters(sign)) {
      this.#isSpace = false;
      take(letter, isQuoted);
    }
  }

  /** How many signs stood together says what they mean, and that is known when another one comes. */
  #endTicks(): void {
    const ticks = this.#ticks;
    this.#ticks = 0;
    if (ticks === 0) return;
    if (ticks >= 3 && this.#ticksBeganLine) this.#isInBlock = !this.#isInBlock;
    else if (this.#isInBlock) return;
    else if (this.#code === ticks) this.#code = 0;
    else if (this.#code === 0) this.#code = ticks;
  }

  #newLine(): void {
    // A paragraph ends whatever was never closed in it.
    if (this.#isLineStart) {
      this.#code = 0;
      this.#closes = "";
    }
    this.#isLineStart = true;
    this.#isQuotedLine = false;
  }

  #quote(sign: string): void {
    if (sign === ">" && this.#isLineStart) this.#isQuotedLine = true;
    else if (this.#closes !== "") {
      if (sign === this.#closes || (this.#closes === "“" && sign === "”")) this.#closes = "";
    } else if (sign !== '"' || !isWordSign(this.#before)) this.#closes = CLOSES[sign] ?? "";
  }
}

/** The texts in the arguments of a call. Every letter counts, because `-d` and `-D` are two commands. */
export class ArgumentReader implements LetterReader {
  readonly #signs = new WholeSigns();
  /** `{` and `[` that are open. */
  readonly #open: string[] = [];
  /** The next text in an object is the name of a member. */
  #isName = false;
  #isInText = false;
  /** What came of `\u03b1` so far. */
  #escape = "";
  /** The first half of a pair that was written as two escapes. */
  #half = "";
  #isSpace = false;

  read(delta: string, take: Take): void {
    for (const sign of this.#signs.of(delta)) {
      if (this.#isInText) this.#inText(sign, take);
      else this.#outside(sign);
    }
  }

  #outside(sign: string): void {
    if (sign === '"') this.#isInText = true;
    else if (sign === "{" || sign === "[") {
      this.#open.push(sign);
      this.#isName = sign === "{";
    } else if (sign === "}" || sign === "]") {
      this.#open.pop();
      this.#isName = false;
    } else if (sign === ",") this.#isName = this.#open.at(-1) === "{";
    else if (sign === ":") this.#isName = false;
  }

  #inText(sign: string, take: Take): void {
    if (this.#escape !== "") {
      this.#escape += sign;
      const letter = unescaped(this.#escape);
      if (letter === null) return;
      this.#escape = "";
      this.#give(letter, take);
    } else if (sign === "\\") this.#escape = sign;
    else if (sign === '"') {
      this.#isInText = false;
      this.#isSpace = false;
      this.#half = "";
      if (!this.#isName) take(BETWEEN, false);
    } else this.#give(sign, take);
  }

  #give(given: string, take: Take): void {
    if (this.#isName) return;
    const sign = this.#half + given;
    this.#half = /^[\ud800-\udbff]$/.test(sign) ? sign : "";
    if (this.#half !== "") return;
    const isSpace = sign === " " || sign === "\t";
    if (!isSpace) for (const letter of exactLetters(sign)) take(letter, false);
    else if (!this.#isSpace) take(" ", false);
    this.#isSpace = isSpace;
  }
}

/** An accent may be one sign with its letter or two. That is no difference that anybody has made. */
const exactLetters = (text: string) => text.normalize("NFD");

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };

/** The letter of an escape, or null when it is not whole yet. */
function unescaped(written: string): string | null {
  const [, kind = "", ...digits] = written;
  if (kind !== "u") return ESCAPES[kind] ?? kind;
  if (digits.length < 4) return null;
  const code = Number.parseInt(digits.join(""), 16);
  return Number.isNaN(code) ? "\ufffd" : String.fromCharCode(code);
}

/** A phrase as each of the readers gives it. */
export function lettersOf(phrase: string, kind: "text" | "arguments"): string[] {
  const letters: string[] = [];
  let isSpace = false;
  for (const sign of phrase.trim()) {
    const isGap = kind === "text" ? /\s/.test(sign) : sign === " " || sign === "\t";
    if (!isGap) letters.push(...(kind === "text" ? plainLetters(sign) : exactLetters(sign)));
    else if (!isSpace) letters.push(" ");
    isSpace = isGap;
  }
  return letters;
}

export const isInWord = isWordSign;
