/**
 * Finds triggers while an answer comes in (plan 7.6). A trigger is a phrase, and it counts only as whole words: `skip` is not
 * found in `skipped`. So a trigger that ends with a letter is known when the next letter is there, or the end of the part.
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

/** Why nobody can wait for this phrase, or null. */
export function triggerProblem(phrase: string): string | null {
  if (phrase.trim() === "") return "it is empty";
  if (/\p{Cc}/u.test(phrase.replace(/[\n\t]/g, ""))) return "it has control signs";
  const letters = lettersOf(phrase, "text");
  if (letters.length > MOST_TRIGGER_LETTERS)
    return `it is longer than ${MOST_TRIGGER_LETTERS} letters`;
  return letters.filter(isInWord).length < LEAST_LETTERS ? "it is too short" : null;
}

type Kind = StreamPiece["kind"];

export class Triggers {
  readonly #phrases: Readonly<Record<Kind, Phrases>>;

  constructor(triggers: readonly Trigger[]) {
    const phrasesFor = (kind: Kind) =>
      new Phrases(triggers.map(({ id, phrase }) => ({ id, letters: lettersOf(phrase, kind) })));
    this.#phrases = { text: phrasesFor("text"), arguments: phrasesFor("arguments") };
  }

  /** For one answer. */
  reader(): TriggerReader {
    return new TriggerReader(this.#phrases);
  }
}

export class TriggerReader {
  readonly #phrases: Readonly<Record<Kind, Phrases>>;
  /** Each part of the answer has its own text. */
  readonly #parts = new Map<number, PartReader>();

  constructor(phrases: Readonly<Record<Kind, Phrases>>) {
    this.#phrases = phrases;
  }

  see({ kind, index, delta, isEnd }: StreamPiece): FoundTrigger[] {
    let part = this.#parts.get(index);
    if (part === undefined) {
      part = new PartReader(
        kind === "text" ? new ProseReader() : new ArgumentReader(),
        this.#phrases[kind],
      );
      this.#parts.set(index, part);
    }
    return part.see(delta, isEnd);
  }
}

class PartReader {
  readonly #letters: LetterReader;
  readonly #phrases: Phrases;
  #place = 0;
  /** Whether each of the last letters belongs to a word, in a ring. */
  readonly #words: Uint8Array;
  #count = 0;
  /** Phrases that have just ended and that the next letter could make a part of a longer word. */
  #waiting: FoundTrigger[] = [];

  constructor(letters: LetterReader, phrases: Phrases) {
    this.#letters = letters;
    this.#phrases = phrases;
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
      if (!isWord) found.push(...this.#waiting);
      this.#waiting = [];
    }
    this.#place = this.#phrases.step(this.#place, letter);
    for (const phrase of this.#phrases.endingAt(this.#place)) {
      if (this.#isInsideWord(phrase)) continue;
      (isWord ? this.#waiting : found).push({ id: phrase.id, isQuoted });
    }
    this.#words[this.#count % this.#words.length] = isWord ? 1 : 0;
    this.#count += 1;
  }

  /** Whether a letter of the same word stands before the phrase, whose last letter is the one that comes now. */
  #isInsideWord({ letters }: Phrase): boolean {
    const first = this.#count - letters.length + 1;
    if (first < 1 || !isInWord(letters[0] ?? "")) return false;
    return this.#words[(first - 1) % this.#words.length] === 1;
  }
}
