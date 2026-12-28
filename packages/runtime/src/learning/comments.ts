/** The comments in a text that was written, and the language of each. No parser of a language is asked: this knows the marks and the quotes. */
import type { Language } from "./lesson.ts";
import { languageOf } from "./words.ts";

interface Style {
  /** From here to the end of the line. */
  readonly lines: readonly string[];
  readonly blocks: readonly (readonly [open: string, close: string])[];
  readonly quotes: string;
  /** A text in three quotes at the head of a file, a class or a function explains it. */
  readonly hasDocstrings?: true;
}

const HASH: Style = { lines: ["#"], blocks: [], quotes: "'\"" };
const PYTHON: Style = { ...HASH, hasDocstrings: true };
const SLASH: Style = { lines: ["//"], blocks: [["/*", "*/"]], quotes: "'\"`" };
// A quote alone is a lifetime there.
const RUST: Style = { ...SLASH, quotes: '"' };
const CSS: Style = { lines: [], blocks: [["/*", "*/"]], quotes: "'\"" };
const DASH: Style = { lines: ["--"], blocks: [["/*", "*/"]], quotes: "'\"" };
const MARKUP: Style = { lines: [], blocks: [["<!--", "-->"]], quotes: "" };

const ENDINGS: readonly (readonly [string, Style])[] = [
  ["py pyi", PYTHON],
  ["sh bash zsh rb pl r jl yaml yml toml makefile dockerfile", HASH],
  [
    "ts tsx js jsx mjs cjs mts cts java kt kts swift c h cc cpp hpp cs go scala dart php scss less",
    SLASH,
  ],
  ["rs", RUST],
  ["css", CSS],
  ["sql lua hs", DASH],
  ["html htm xml vue svelte", MARKUP],
];
const STYLES: ReadonlyMap<string, Style> = new Map(
  ENDINGS.flatMap(([endings, style]) => endings.split(" ").map((one) => [one, style] as const)),
);

/** Before a mark in a regular expression such as `/[/*]/`. A comment begins after a space or a sign that ends something. */
const IN_A_PATTERN = /[^\s({,;=)}>:]/u;

/** Each comment as one line of words. A file whose marks nobody knows here has none, and a text for people has none either. */
export function commentsIn(path: string, text: string): string[] {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  const style = STYLES.get(name.split(".").at(-1) ?? "");
  if (style === undefined) return [];
  const found: string[] = [];
  /** For each quote the end of the line on which it is never closed, so that no line is searched twice for it. */
  const open = new Map<string, number>();
  let isLineBlank = true;
  /** The last sign that is no space and in no comment. */
  let last = "";
  const until = (close: string, from: number): number => {
    const end = text.indexOf(close, from);
    return end < 0 ? text.length : end;
  };
  for (let at = 0; at < text.length; ) {
    const sign = text[at] as string;
    const block = style.blocks.find(([mark]) => text.startsWith(mark, at));
    if (block !== undefined && !IN_A_PATTERN.test(text.slice(Math.max(0, at - 1), at))) {
      const end = until(block[1], at + block[0].length);
      found.push(text.slice(at + block[0].length, end));
      at = end + block[1].length;
      continue;
    }
    const isApart = at === 0 || /\s/u.test(text[at - 1] as string);
    const mark = isApart ? style.lines.find((one) => text.startsWith(one, at)) : undefined;
    if (mark !== undefined) {
      const end = until("\n", at);
      found.push(text.slice(at + mark.length, end));
      at = end;
      continue;
    }
    // `r"""` and `u"""` begin a docstring too.
    if (style.hasDocstrings && isLineBlank && /^[ru]["']{3}/iu.test(text.slice(at, at + 4))) {
      at += 1;
      continue;
    }
    if (style.quotes.includes(sign)) {
      const three = sign.repeat(3);
      if (style.hasDocstrings && text.startsWith(three, at)) {
        const end = until(three, at + 3);
        // In a call or a list it is a value, for example a question to a database.
        if (isLineBlank && (last === "" || last === ":")) found.push(text.slice(at + 3, end));
        at = end + 3;
      } else {
        at = endOfString(text, at, open);
      }
      isLineBlank = false;
      last = sign;
      continue;
    }
    if (sign === "\n") isLineBlank = true;
    else if (!/\s/u.test(sign)) {
      isLineBlank = false;
      last = sign;
    }
    at += 1;
  }
  return found.flatMap((one) => {
    const words = wordsOf(one);
    return words === "" ? [] : [words];
  });
}

/** Where the text in these quotes ends. A quote that nothing closes on its line is a sign like any other. */
function endOfString(text: string, from: number, open: Map<string, number>): number {
  const quote = text[from] as string;
  if (from < (open.get(quote) ?? 0)) return from + 1;
  for (let at = from + 1; at < text.length; at += 1) {
    const sign = text[at];
    if (sign === "\\") at += 1;
    else if (sign === quote) return at + 1;
    else if (sign === "\n" && quote !== "`") {
      open.set(quote, at);
      return from + 1;
    }
  }
  open.set(quote, text.length);
  return from + 1;
}

/** Without the signs that only draw the comment. The first line of a script names its program. */
function wordsOf(comment: string): string {
  if (comment.startsWith("!/")) return "";
  const lines = comment.split("\n").map((line) => line.replace(/^[\s*/#!-]+/u, "").trim());
  return lines.filter((line) => line !== "").join(" ");
}

/** Words to another program, and the head with the rights of somebody. */
const TO_A_TOOL =
  /^(?:@?ts-|eslint|biome|prettier|pylint|ruff|mypy|pyright|type:|noqa|pragma|fmt:|isort|istanbul|c8 |v8 |spdx|copyright|©|#?(?:end)?region|clippy)/iu;
/** A word for people: letters alone. `useState`, `a.py`, `F401` and `max_count` are names. */
const WORD = /^\p{Lu}?\p{Ll}+$/u;
const FEWEST_WORDS = 3;

/** The language of one comment, or null when it is a mark for a tool, a few names, or has too few words. */
export function languageOfComment(comment: string): Language | null {
  if (TO_A_TOOL.test(comment)) return null;
  const words = comment
    .replace(/`[^`]*`/gu, " ")
    .split(/[\s,;:!?()«»"'“”·…]+|\.(?=\s|$)/u)
    .filter((word) => WORD.test(word.normalize("NFC")));
  return words.length < FEWEST_WORDS ? null : languageOf(words.join(" "));
}
