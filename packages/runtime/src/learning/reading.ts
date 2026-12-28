/**
 * Reads a message: whose words its sentences are, what they say to the harness, and what they ask for (wishes.ts).
 */
import type { Language } from "./lesson.ts";
import * as lexicon from "./lexicon.ts";
import {
  commentLanguageIn,
  hasPhrase,
  is,
  isMark,
  joined,
  phraseAt,
  type Wish,
  wishesIn,
} from "./wishes.ts";
import { endsOf, isGreek, isTyped, type Sentence, sentencesOf, type Word } from "./words.ts";

/** What a message says to the harness, apart from what it asks for. */
export type Signal =
  | "denial"
  | "wrong"
  | "again"
  | "insists"
  | "take_back"
  | "content"
  | "why"
  | "standing"
  | "one_time"
  | "question";

export interface Reading {
  readonly language: Language;
  readonly wishes: readonly Wish[];
  readonly signals: ReadonlySet<Signal>;
  readonly when: string | null;
}

const MAX_WHEN_WORDS = 14;
/** A longer sentence is no order. It is passed over, so that a paste without a full stop costs nothing. */
const MAX_SENTENCE_WORDS = 80;

export function read(message: string): Reading {
  const signals = new Set<Signal>();
  const wishes: Wish[] = [];
  let when: string | null = null;
  let isAboutComments = false;
  const text = endsOf(message.normalize("NFC"));
  for (const sentence of isTyped(message) ? ownIn(sentencesOf(text)) : []) {
    if (sentence.words.length > MAX_SENTENCE_WORDS || isAboutText(sentence.words)) continue;
    const kept = withoutPhrases(sentence.words, lexicon.HARMLESS, signals);
    const asks = sentence.isQuestion && !isPolite(kept);
    if (asks) signals.add("question");
    noteSignals(kept, asks, signals);
    if (kept.some((word) => is(word, lexicon.ELSEWHERE))) continue;
    const scoped = cutWhen(kept, text);
    when ??= asks ? null : scoped.when;
    // `The comments are bad. In Greek, please.` is no word about the answers.
    const isBare = isAboutComments && !kept.some((word) => is(word, lexicon.ANSWER));
    const found = wishesIn(scoped.words).filter(
      (wish) => !isSubject(wish, kept) && !(wish.kind === "language" && isBare),
    );
    isAboutComments ||= kept.some((word) => is(word, lexicon.COMMENTS));
    if (!asks) wishes.push(...found);
    else if (kept.some((word) => is(word, lexicon.WHY)) && (found.length > 0 || isShort(kept))) {
      signals.add("why");
    }
  }
  return { language: isGreek(text) ? "el" : "en", wishes: joined(wishes), signals, when };
}

/**
 * The sentences that are of the person. What somebody else says is told and not asked for, and what stands after `the page
 * says:` or below a line that ends with a colon is most often a text that the person shows. An order that is lost here can be
 * given again, and one of a stranger must not become a rule.
 */
function ownIn(sentences: readonly Sentence[]): Sentence[] {
  const own: Sentence[] = [];
  let shown = -1;
  for (const sentence of sentences) {
    const { words, colon, part } = sentence;
    if (part === shown) continue;
    const isTold = words.some((word) => is(word, lexicon.TELLS)) || hasPhrase(words, lexicon.TOLD);
    if (colon === "at_end_of_line" || (isTold && colon === "inside")) shown = part;
    if (!isTold) own.push(sentence);
  }
  return own;
}

/** `Show me how it goes with pnpm instead of npm`: a contrast of names is what the text is about. */
function isSubject(wish: Wish, words: readonly Word[]): boolean {
  if (["language", "comments", "at_most"].includes(wish.kind)) return false;
  const first = words.find((word) => !isMark(word) && !is(word, lexicon.POLITE) && !is(word, NOW));
  return is(first, lexicon.SHOWS) && !words.some((word) => is(word, lexicon.AGAIN));
}
const NOW = new lexicon.WordList("now then next τωρα μετα");

/** `Add a note that nobody should use npm`: the wish is a part of the text, and not a word to the harness. */
function isAboutText(words: readonly Word[]): boolean {
  const real = words.filter((word) => !isMark(word));
  if (!is(real[0], lexicon.PUTS) || !real.some((word) => is(word, lexicon.TEXTS))) return false;
  // `Write the comments in Greek` says how, and not what.
  return commentLanguageIn(words) === null;
}

/** `Why axios?` */
const isShort = (words: readonly Word[]): boolean =>
  words.filter((word) => !isMark(word)).length <= 3;

/** The words with a mark in place of every harmless phrase. */
function withoutPhrases(
  words: readonly Word[],
  phrases: readonly (readonly string[])[],
  signals: Set<Signal>,
): Word[] {
  const kept: Word[] = [];
  for (let at = 0; at < words.length; ) {
    const length = Math.max(0, ...phrases.map((phrase) => phraseAt(words, at, phrase)));
    const word = words[at] as Word;
    if (length === 0) {
      kept.push(word);
      at += 1;
      continue;
    }
    if (words.slice(at, at + length).some((part) => is(part, lexicon.CONTENT))) {
      signals.add("content");
    }
    kept.push({ plain: ",", text: ",", start: word.start, end: word.start, kind: "mark" });
    at += length;
  }
  return kept;
}

/** `Could you use …?` asks for work, and `…, ok?` too. */
function isPolite(words: readonly Word[]): boolean {
  const real = words.filter((word) => !isMark(word));
  return is(real[0], lexicon.POLITE) || is(real.at(-1), lexicon.TAG);
}

function noteSignals(words: readonly Word[], asks: boolean, signals: Set<Signal>): void {
  const first = words.findIndex((word) => !isMark(word));
  const start = words[first];
  if (is(start, lexicon.NO) || is(start, lexicon.NOT)) {
    const next = words[first + 1];
    // `No file has it` says something about files. `No, use …` speaks to the harness.
    const isAlone = next === undefined || isMark(next) || next.kind === "name";
    if (isAlone || isGreek(start?.text ?? "") || startsWish(next)) signals.add("denial");
  }
  if (words.some((word) => is(word, lexicon.CONTENT))) signals.add("content");
  if (words.some((word) => is(word, lexicon.AGAIN)) || hasPhrase(words, lexicon.REDO)) {
    signals.add("again");
  }
  if (words.some((word) => is(word, lexicon.ALWAYS)) || hasPhrase(words, lexicon.STANDING)) {
    signals.add("standing");
  } else if (words.some((word) => is(word, lexicon.ONE_TIME)) || hasPhrase(words, THIS_TIME)) {
    signals.add("one_time");
  }
  if (asks || hasPhrase(words, lexicon.OWN_MISTAKE)) return;
  if (hasPhrase(words, lexicon.INSISTS)) signals.add("insists");
  if (saysWrong(words) || hasPhrase(words, [...lexicon.NOT_ASKED, ...lexicon.SHOULD_HAVE])) {
    signals.add("wrong");
  }
  if (words.some((word) => is(word, lexicon.TAKE_BACK))) signals.add("take_back");
}

const THIS_TIME = [
  ["this", "time"],
  ["for", "this", "one"],
  ["αυτη", "τη", "φορα"],
  ["αυτην", "την", "φορα"],
  ["μονο", "για", "αυτο"],
];
/** A longer sentence with `wrong` tells about something, for example a bug. */
const MAX_WRONG_WORDS = 8;
/** The work is `it`, `that` or one name: `npm is wrong`. */
const MAX_BEFORE_WRONG = 3;

const startsWish = (word: Word): boolean =>
  [lexicon.USE, lexicon.TOUCH, lexicon.ANSWER, lexicon.FORBIDS].some((list) => is(word, list));

/** `Wrong file`, `that is wrong`. `The build says something is wrong with the port` is a report. */
function saysWrong(words: readonly Word[]): boolean {
  const real = words.filter((word) => !isMark(word) && !is(word, lexicon.NO));
  if (real.length > MAX_WRONG_WORDS) return false;
  const at = real.findIndex((word) => is(word, lexicon.WRONG));
  if (at === 0) return true;
  const isJudged = at > 0 && at <= MAX_BEFORE_WRONG && is(real[at - 1], lexicon.JUDGES);
  const isTooBig = real[0]?.plain === "πολυ" && is(real[1], lexicon.SIZES);
  return (isJudged && real[at + 1]?.plain !== "with") || is(real[0], lexicon.TOO) || isTooBig;
}

/** Takes `when you install packages, …` out of the sentence. */
function cutWhen(
  words: readonly Word[],
  text: string,
): { words: readonly Word[]; when: string | null } {
  const at = words.findIndex((word) => is(word, lexicon.WHEN));
  if (at < 0) return { words, when: null };
  const isFirst = words.slice(0, at).every(isMark);
  const comma = words.findIndex((word, index) => index > at && isMark(word));
  const end = comma < 0 ? words.length : comma;
  if ((isFirst && comma < 0) || end - at < 2 || end - at > MAX_WHEN_WORDS)
    return { words, when: null };
  const when = text.slice((words[at] as Word).start, (words[end - 1] as Word).end);
  return { words: [...words.slice(0, at), ...words.slice(end)], when };
}
