/**
 * A message as words. Trigger words are compared in a plain form (no accents, small letters, one sigma), and every word
 * knows its place, so that a name is taken over exactly as the person wrote it.
 *
 * The package `context` folds words too, but it is built on this one, so it cannot be used from here.
 */
import type { Language } from "./lesson.ts";
import { isSmall } from "./lexicon.ts";

export interface Word {
  readonly plain: string;
  /** The word as it was written, without its quotes. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** A `name` stood in quotes or as code: it is a thing that is meant, and never a word that speaks to the harness. */
  readonly kind: "word" | "name" | "mark";
}

export interface Sentence {
  readonly words: readonly Word[];
  readonly isQuestion: boolean;
  /** Where it has a colon: what comes after it may be a text that the person shows. */
  readonly colon: "none" | "inside" | "at_end_of_line";
  /** The number of the part. A block of code or a quote ends a part, and after it the person speaks again. */
  readonly part: number;
}

/** Longer quotes are somebody else's words, or a paste. A command as code may have more words. */
const MAX_NAME_WORDS = 3;
const MAX_CODE_WORDS = 8;
const MAX_NAME_LETTERS = 80;

const PIECES = new RegExp(
  [
    "(?<fence>```[\\s\\S]*?(?:```|(?![\\s\\S])))",
    "(?<cited>^[ \\t]*>.*$)",
    "`(?<code>[^`\\n]+)`",
    "«(?<greek>[^»]*)»",
    "“(?<curly>[^”]*)”",
    '"(?<straight>[^"\\n]*)"',
    "(?<=^|[\\s(])'(?<single>[^'\\n]+)'(?=$|[\\s.,;:!?)])",
    "(?<word>-{0,2}[\\p{L}\\p{N}_@~$#./\\\\][\\p{L}\\p{N}\\p{M}_@~$#./\\\\:+*=%&'’-]*)",
    "(?<mark>[^\\s])",
    "(?<line>\\n)",
  ].join("|"),
  "gmu",
);
const ENDS: ReadonlySet<string> = new Set([".", "!", "?", ";", "…", "\n"]);
/** What may stand at the end of a word without being a part of it. */
const LOOSE_END = /[.:'’…]+$/u;

/** The same letters without accents and case. `Όχι`, `ΟΧΙ` and `οχι` are one word. */
export function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .replaceAll("’", "'")
    .normalize("NFC");
}

export const isGreek = (text: string): boolean => /\p{Script=Greek}/u.test(text);

/** What a person types is short. Of a longer message, a paste with a word before or after it, both ends are read. */
const MAX_END = 4_000;

export const endsOf = (text: string): string =>
  text.length <= 2 * MAX_END ? text : `${text.slice(0, MAX_END)}\n${text.slice(-MAX_END)}`;

const BLOCKS = /```[\s\S]*?(?:```|$)|^[ \t]*>.*$/gmu;
const MAX_TYPED_LINES = 8;
const MAX_TYPED_LETTERS = 800;

/** What a person types to correct something is short. In a longer message nobody can tell whose words an order is. */
export function isTyped(message: string): boolean {
  const own = message.replace(BLOCKS, "\n");
  const lines = own.split("\n").filter((line) => line.trim() !== "").length;
  return lines <= MAX_TYPED_LINES && own.length <= MAX_TYPED_LETTERS;
}

/** The sentences of a message. Pasted text, long quotes and blocks of code leave only a mark behind. */
export function sentencesOf(message: string): Sentence[] {
  const sentences: Sentence[] = [];
  let words: Word[] = [];
  let colon: Sentence["colon"] = "none";
  let part = 0;
  const close = (end: string) => {
    if (words.some((word) => word.kind !== "mark")) {
      const greek = words.some((word) => isGreek(word.text));
      const isQuestion = end === "?" || (end === ";" && greek);
      if (end === "\n" && words.at(-1)?.text === ":") colon = "at_end_of_line";
      sentences.push({ words, isQuestion, colon, part });
    } else if (end === "?" && sentences.length > 0) {
      // A question whose words were all a quote.
      sentences.push({ words: [], isQuestion: true, colon, part });
    }
    words = [];
    colon = "none";
  };
  const addColon = (at: number) => {
    words.push(wordAt(":", at, "mark"));
    colon = "inside";
  };
  for (const found of message.normalize("NFC").matchAll(PIECES)) {
    const { word, mark, line, fence, cited, code } = found.groups ?? {};
    const quoted = code ?? quoteIn(found.groups ?? {});
    const at = found.index;
    if (word !== undefined) {
      const text = word.replace(LOOSE_END, "");
      const dots = word.slice(text.length);
      const isWord = /[\p{L}\p{N}]/u.test(text);
      if (isWord) words.push(wordAt(text, at, "word"));
      else if (text !== "") words.push(wordAt(",", at, "mark"));
      if (/[.…]/u.test(dots)) close(".");
      else if (dots.includes(":")) addColon(at + text.length);
    } else if (
      quoted !== undefined &&
      isName(quoted, code === undefined ? MAX_NAME_WORDS : MAX_CODE_WORDS)
    ) {
      words.push(wordAt(quoted, at + 1, "name"));
    } else if (mark !== undefined && ENDS.has(mark)) {
      close(mark);
    } else if (line !== undefined || fence !== undefined || cited !== undefined) {
      close("\n");
      if (line === undefined) part += 1;
    } else if (mark === ":") {
      addColon(at);
    } else {
      words.push(wordAt(",", at, "mark"));
    }
  }
  close("");
  return sentences;
}

function quoteIn(groups: { [name: string]: string | undefined }): string | undefined {
  return groups.greek ?? groups.curly ?? groups.straight ?? groups.single;
}

function isName(quoted: string, most: number): boolean {
  const text = quoted.trim();
  if (text === "" || text.length > MAX_NAME_LETTERS) return false;
  return text.split(/\s+/u).length <= most;
}

function wordAt(text: string, start: number, kind: Word["kind"]): Word {
  return { plain: plain(text), text, start, end: start + text.length, kind };
}

/** The letters of a word that carry its meaning in Greek and in English: `γράψε` and `γράψεις` begin alike. */
const STEM = 5;
const MIN_WORD = 3;

/** How much of an earlier request is in this one, from 0 to 1. */
export function sameRequest(earlier: string, now: string): number {
  const before = stems(earlier);
  if (before.size < 2) return 0;
  const after = stems(now);
  return [...before].filter((stem) => after.has(stem)).length / before.size;
}

function stems(text: string): Set<string> {
  const words = sentencesOf(endsOf(text)).flatMap((sentence) => sentence.words);
  return new Set(
    words
      .filter(
        ({ kind, plain: word }) => kind !== "mark" && word.length >= MIN_WORD && !isSmall(word),
      )
      .map((word) => word.plain.slice(0, STEM)),
  );
}

/** The language of a text for people. Code in it does not count, and neither do a few names. */
export function languageOf(text: string): Language | null {
  const prose = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/gu, " ");
  const greek = prose.match(/\p{Script=Greek}/gu)?.length ?? 0;
  const latin = prose.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (greek + latin < 2) return null;
  return greek >= latin / 2 ? "el" : "en";
}
