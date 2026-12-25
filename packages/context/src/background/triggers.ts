/**
 * Finds triggers while an answer comes in (plan 7.6). A trigger is a phrase, and it counts only as whole words: `skip` is not
 * found in `skipped`. So a trigger that ends with a letter is known when the next letter is there, or the end of the part.
 *
 * ` ... ` in a trigger is a gap: `git push ... --force` is also found in `git push origin main --force`. The parts have to come in
 * this order, each after a space, in one line and one command. There is no other sign with a meaning, so every trigger still
 * costs one look at each letter, whoever has written it.
 */
import type { StreamPiece } from "@harness/runtime";
import {
  ArgumentReader,
  BETWEEN,
  isInWord,
  type LetterReader,
  lettersOf,
  ProseReader,
} from "./letters.ts";
import { type Phrase, Phrases } from "./phrases.ts";

export interface Trigger {
  readonly id: number;
  readonly phrase: string;
}

export interface FoundTrigger {
  readonly id: number;
  /** The model speaks about these words: they stand in quotes, in code or in a quoted line. */
  readonly isQuoted: boolean;
}

export const MOST_TRIGGER_LETTERS = 200;
/** A shorter one would be found in almost every answer. */
const LEAST_LETTERS = 3;
const GAP = /(?:^|\s)\.\.\.(?=\s|$)/;
const MOST_PARTS = 4;
/** So many letters may stand in one gap. The options of a command are not far from it. */
const WIDEST_GAP = 200;
/** Behind these signs begins another text, line or command. */
const ENDS_OF_GAP = new Set([BETWEEN, "\n", ";", "&", "|"]);

/** Why nobody can wait for this phrase, or null. */
export function triggerProblem(phrase: string): string | null {
  if (phrase.trim() === "") return "it is empty";
  if (/\p{Cc}/u.test(phrase.replace(/[\n\t]/g, ""))) return "it has control signs";
  const letters = lettersOf(phrase, "text");
  if (letters.length > MOST_TRIGGER_LETTERS)
    return `it is longer than ${MOST_TRIGGER_LETTERS} letters`;
  if (letters.filter(isInWord).length < LEAST_LETTERS) return "it is too short";
  const parts = phrase.split(GAP);
  return parts.length > MOST_PARTS || parts.some((part) => part.trim() === "")
    ? `a gap needs words on both sides, and there are ${MOST_PARTS} parts at most`
    : null;
}

/** One part of a trigger. The parts of a trigger stand one after the other, so the one before has the number before. */
interface Part {
  readonly trigger: number;
  readonly isFirst: boolean;
  readonly isLast: boolean;
}

type Kind = StreamPiece["kind"];

export class Triggers {
  readonly #phrases: Readonly<Record<Kind, Phrases>>;
  readonly #parts: readonly Part[];

  constructor(triggers: readonly Trigger[]) {
    const parts = triggers.flatMap(({ id, phrase }) =>
      phrase.split(GAP).map((text, at, { length }) => ({
        text,
        trigger: id,
        isFirst: at === 0,
        isLast: at === length - 1,
      })),
    );
    const phrasesFor = (kind: Kind) =>
      new Phrases(
        parts.map(({ text, isFirst }, id) => {
          const letters = lettersOf(text, kind);
          return { id, letters: isFirst ? letters : [" ", ...letters] };
        }),
      );
    this.#parts = parts;
    this.#phrases = { text: phrasesFor("text"), arguments: phrasesFor("arguments") };
  }

  /** For one answer. */
  reader(): TriggerReader {
    return new TriggerReader(this.#phrases, this.#parts);
  }
}

export class TriggerReader {
  readonly #phrases: Readonly<Record<Kind, Phrases>>;
  readonly #parts: readonly Part[];
  /** Each part of the answer has its own text. */
  readonly #texts = new Map<number, TextReader>();

  constructor(phrases: Readonly<Record<Kind, Phrases>>, parts: readonly Part[]) {
    this.#phrases = phrases;
    this.#parts = parts;
  }

  see({ kind, index, delta, isEnd }: StreamPiece): FoundTrigger[] {
    let text = this.#texts.get(index);
    if (text === undefined) {
      text = new TextReader(
        kind === "text" ? new ProseReader() : new ArgumentReader(),
        this.#phrases[kind],
        this.#parts,
      );
      this.#texts.set(index, text);
    }
    return text.see(delta, isEnd);
  }
}

/** A part of a trigger that stands in the text, with the place of its last letter. */
interface Seen {
  readonly phrase: Phrase;
  readonly at: number;
  readonly isQuoted: boolean;
}

class TextReader {
  readonly #letters: LetterReader;
  readonly #phrases: Phrases;
  readonly #parts: readonly Part[];
  #place = 0;
  /** Whether each of the last letters belongs to a word, in a ring. */
  readonly #words: Uint8Array;
  #count = 0;
  /** Phrases that have just ended and that the next letter could make a part of a longer word. */
  #waiting: Seen[] = [];
  /** By the number of a part: where it stood last, with all parts before it in front of it. */
  readonly #begun = new Map<number, Seen>();

  constructor(letters: LetterReader, phrases: Phrases, parts: readonly Part[]) {
    this.#letters = letters;
    this.#phrases = phrases;
    this.#parts = parts;
    this.#words = new Uint8Array(phrases.longest + 1);
  }

  see(delta: string, isEnd: boolean): FoundTrigger[] {
    const found: FoundTrigger[] = [];
    const take = (letter: string, isQuoted: boolean) => this.#take(letter, isQuoted, found);
    this.#letters.read(delta, take);
    if (isEnd) take(BETWEEN, false);
    return found;
  }

  #take(letter: string, isQuoted: boolean, found: FoundTrigger[]): void {
    const isWord = isInWord(letter);
    if (this.#waiting.length > 0) {
      if (!isWord) for (const seen of this.#waiting) this.#ended(seen, found);
      this.#waiting = [];
    }
    if (ENDS_OF_GAP.has(letter)) this.#begun.clear();
    this.#place = this.#phrases.step(this.#place, letter);
    for (const phrase of this.#phrases.endingAt(this.#place)) {
      if (this.#isInsideWord(phrase)) continue;
      const seen = { phrase, at: this.#count, isQuoted };
      if (isWord) this.#waiting.push(seen);
      else this.#ended(seen, found);
    }
    this.#words[this.#count % this.#words.length] = isWord ? 1 : 0;
    this.#count += 1;
  }

  /** A part stands there as whole words. With its last part a trigger is found. */
  #ended(seen: Seen, found: FoundTrigger[]): void {
    const { id, letters } = seen.phrase;
    const part = this.#parts[id];
    if (part === undefined) throw new RangeError(`there is no part ${id}`);
    let { isQuoted } = seen;
    if (!part.isFirst) {
      const before = this.#begun.get(id - 1);
      const gap = seen.at - letters.length - (before?.at ?? 0);
      if (before === undefined || gap < 0 || gap > WIDEST_GAP) return;
      isQuoted ||= before.isQuoted;
    }
    if (part.isLast) found.push({ id: part.trigger, isQuoted });
    else this.#begun.set(id, { ...seen, isQuoted });
  }

  /** Whether a letter of the same word stands before the phrase, whose last letter is the one that comes now. */
  #isInsideWord({ letters }: Phrase): boolean {
    const first = this.#count - letters.length + 1;
    if (first < 1 || !isInWord(letters[0] ?? "")) return false;
    return this.#words[(first - 1) % this.#words.length] === 1;
  }
}
