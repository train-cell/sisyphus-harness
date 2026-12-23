/**
 * Reads what a message asks for: this instead of that, never this, leave that file alone, at most so long. It takes only
 * forms that it knows. A name that it cannot delimit is no name, and then there is nothing to learn.
 */
import type { Language, Unit } from "./lesson.ts";
import * as lexicon from "./lexicon.ts";
import { endsOf, isGreek, sentencesOf, type Word } from "./words.ts";

export type Wish =
  /** This and not that. `use` is null when the message only forbids. */
  | { readonly kind: "swap"; readonly use: string | null; readonly avoid: string }
  /** This, and no word of what was wrong. */
  | { readonly kind: "use"; readonly use: string }
  | { readonly kind: "without"; readonly avoid: string }
  | { readonly kind: "leave"; readonly path: string }
  | { readonly kind: "only"; readonly path: string }
  | { readonly kind: "language"; readonly language: Language }
  | { readonly kind: "at_most"; readonly count: number; readonly unit: Unit };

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

const MAX_TERM_WORDS = 4;
const MAX_WHEN_WORDS = 14;
/** A longer sentence is no order. It is passed over, so that a paste without a full stop costs nothing. */
const MAX_SENTENCE_WORDS = 80;

export function read(message: string): Reading {
  const signals = new Set<Signal>();
  const wishes: Wish[] = [];
  let when: string | null = null;
  const text = endsOf(message.normalize("NFC"));
  for (const sentence of sentencesOf(text)) {
    if (sentence.words.length > MAX_SENTENCE_WORDS) continue;
    // What somebody else says is told, and not asked for.
    if (sentence.words.some((word) => is(word, lexicon.TELLS))) continue;
    if (isAboutText(sentence.words)) continue;
    const kept = withoutPhrases(sentence.words, lexicon.HARMLESS, signals);
    const asks = sentence.isQuestion && !isPolite(kept);
    if (asks) signals.add("question");
    noteSignals(kept, asks, signals);
    const scoped = cutWhen(kept, text);
    when ??= asks ? null : scoped.when;
    const found = wishesIn(scoped.words);
    if (!asks) wishes.push(...found);
    else if (kept.some((word) => is(word, lexicon.WHY)) && (found.length > 0 || isShort(kept))) {
      signals.add("why");
    }
  }
  return { language: isGreek(text) ? "el" : "en", wishes: joined(wishes), signals, when };
}

const is = (word: Word | undefined, list: lexicon.WordList): boolean =>
  word?.kind === "word" && list.has(word.plain);
const isMark = (word: Word | undefined): boolean => word?.kind === "mark";

function phraseAt(words: readonly Word[], at: number, phrase: readonly string[]): number {
  let place = at;
  for (const [index, part] of phrase.entries()) {
    // `No, thanks` is the phrase `no thanks`.
    if (index > 0 && isMark(words[place])) place += 1;
    const word = words[place];
    if (word?.kind !== "word" || word.plain !== part) return 0;
    place += 1;
  }
  return place - at;
}

/** `Add a note that nobody should use npm`: the wish is a part of the text, and not a word to the harness. */
function isAboutText(words: readonly Word[]): boolean {
  const real = words.filter((word) => !isMark(word));
  return is(real[0], lexicon.PUTS) && real.some((word) => is(word, lexicon.TEXTS));
}

/** `Why axios?` */
const isShort = (words: readonly Word[]): boolean =>
  words.filter((word) => !isMark(word)).length <= 3;

const hasPhrase = (words: readonly Word[], phrases: readonly (readonly string[])[]): boolean =>
  words.some((_, at) => phrases.some((phrase) => phraseAt(words, at, phrase) > 0));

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

// ---- names

const canBeName = (word: Word | undefined): boolean =>
  word !== undefined &&
  (word.kind === "name" || (word.kind === "word" && !lexicon.endsName(word.plain)));

/** The second word of a command is a part of its name: `npm install`, `go run`. */
const SECOND: ReadonlySet<string> = new Set(["install", "run", "call", "import"]);

const isInName = (words: readonly Word[], at: number): boolean =>
  canBeName(words[at]) || (SECOND.has(words[at]?.plain ?? "") && canBeName(words[at - 1]));

/** A command, a package or a file, by its look: `pnpm` in a Greek sentence, `config/app.toml` in every one. */
const looksLikeName = (word: Word): boolean =>
  word.kind === "name" || !isGreek(word.text) || /[\d_/\\@~]|\.\p{L}/u.test(word.text);

const isPath = (word: Word | undefined): word is Word =>
  word !== undefined &&
  !isMark(word) &&
  !/^\w+:\/\//u.test(word.text) &&
  /^(?:[^\s/]*\/)+[^\s/]*$|^\.?[^\s/.][^\s/]*\.[\p{L}\d]{1,10}$/u.test(word.text) &&
  /\p{L}/u.test(word.text);

function textOf(run: readonly Word[]): string | null {
  if (run.length === 0 || run.length > MAX_TERM_WORDS) return null;
  return run.map((word) => word.text).join(" ");
}

/** Of a run of words, the names next to the word that joins them. In a Greek sentence the Latin words are the names. */
function namesOf(run: readonly Word[], nearest: "first" | "last", greek: boolean): string | null {
  const ordered = nearest === "first" ? [...run] : [...run].reverse();
  const quoted = ordered[0];
  if (quoted?.kind === "name") return quoted.text;
  let names = ordered;
  if (greek && quoted !== undefined && looksLikeName(quoted)) {
    const other = ordered.findIndex((word) => !looksLikeName(word));
    names = other < 0 ? ordered : ordered.slice(0, other);
  }
  return textOf(nearest === "first" ? names : names.reverse());
}

/** The name that begins at `at`, and where it ends. */
function nameAfter(
  words: readonly Word[],
  at: number,
  greek: boolean,
): { name: string | null; end: number } {
  let start = at;
  while (SKIPPED.has(words[start]?.plain ?? "") || is(words[start], lexicon.ARTICLES)) start += 1;
  let end = start;
  while (isInName(words, end)) end += 1;
  return { name: namesOf(words.slice(start, end), "first", greek), end };
}

/** Small words between a joining word and its name: `όχι με npm`. */
const SKIPPED: ReadonlySet<string> = new Set(["with", "to", "με", "σε", "για", "απο", "even"]);

/** The name that ends right before `at`. */
function nameBefore(words: readonly Word[], at: number, greek: boolean): string | null {
  let end = at;
  while (isMark(words[end - 1]) || is(words[end - 1], lexicon.FILLERS)) end -= 1;
  // Greek has the verb at the end too: `yarn ήθελα, όχι pnpm`, `pnpm έχουμε, όχι npm`.
  if (is(words[end - 1], lexicon.WANT) || words[end - 1]?.plain === "εχουμε") end -= 1;
  let start = end;
  while (isInName(words, start - 1)) start -= 1;
  return namesOf(words.slice(start, end), "last", greek);
}

// ---- wishes

function wishesIn(words: readonly Word[]): Wish[] {
  const greek = words.some((word) => word.kind === "word" && isGreek(word.text));
  const wishes: Wish[] = [];
  const language = languageIn(words);
  if (language !== null) return [{ kind: "language", language }];
  for (const [at, word] of words.entries()) {
    if (word.kind !== "word") continue;
    const wish =
      dropAt(words, at, greek) ??
      swapAt(words, at, greek) ??
      forbiddenAt(words, at, greek) ??
      onlyAt(words, at) ??
      leaveAt(words, at) ??
      withoutAt(words, at, greek) ??
      limitAt(words, at) ??
      useAt(words, at, greek);
    if (wish !== null) wishes.push(wish);
  }
  return wishes;
}

/** `Answer in Greek`, or a sentence that is only `in Greek`. */
function languageIn(given: readonly Word[]): Language | null {
  const words = withoutOtherLanguage(given);
  const at = words.findIndex((word) => lexicon.LANGUAGES[word.plain] !== undefined);
  const joint = words[at - 1]?.plain;
  const isJoined = joint === "in" || joint === "στα" || joint === "μου" || joint === "μασ";
  if (at < 1 || !(isJoined || is(words[at - 1], lexicon.ANSWER))) return null;
  const real = words.filter((word) => !isMark(word) && !is(word, lexicon.FILLERS));
  const speaks = words.slice(0, at).some((word) => is(word, lexicon.ANSWER));
  // `Write the README in English` is about a file, and `Γράψε το README στα αγγλικά` too.
  const first = words.findIndex((word) => is(word, lexicon.ANSWER));
  const other = words.slice(first + 1, Math.max(at - 1, first + 1)).some(canBeName);
  if (!(speaks && !other) && real.length > 2) return null;
  return lexicon.LANGUAGES[words[at]?.plain ?? ""] ?? null;
}

/** `…, not English`, `…, όχι στα αγγλικά` adds nothing to the language that is wanted. */
function withoutOtherLanguage(words: readonly Word[]): readonly Word[] {
  const at = words.findIndex((word, index) => index > 0 && is(word, lexicon.NOT));
  if (at < 0) return words;
  const isJoint = ["in", "στα"].includes(words[at + 1]?.plain ?? "");
  const end = at + (isJoint ? 2 : 1);
  const isLanguage = lexicon.LANGUAGES[words[end]?.plain ?? ""] !== undefined;
  return isLanguage ? [...words.slice(0, at), ...words.slice(end + 1)] : words;
}

/** `Drop X and use Y`, `replace X with Y`, «βγάλε το X και βάλε Y». Without the other name it is new work. */
function dropAt(words: readonly Word[], at: number, greek: boolean): Wish | null {
  if (!is(words[at], lexicon.DROP)) return null;
  const { name: avoid, end } = nameAfter(words, at + 1, greek);
  const joint = words[end]?.plain ?? "";
  if (avoid === null || !["and", "with", "for", "και", "με"].includes(joint)) return null;
  let next = end + 1;
  const needsVerb = joint === "and" || joint === "και";
  if (needsVerb && !is(words[next], lexicon.USE)) return null;
  if (needsVerb) next += 1;
  const { name: use } = nameAfter(words, next, greek);
  return use === null ? null : { kind: "swap", use, avoid };
}

function swapAt(words: readonly Word[], at: number, greek: boolean): Wish | null {
  const word = words[at] as Word;
  const plainAt = (place: number) => words[place]?.plain;
  if (is(word, lexicon.INSTEAD) || (word.plain === "than" && saysRather(words, at))) {
    const skip = ["of", "για", "του", "τησ", "των"].includes(plainAt(at + 1) ?? "") ? 2 : 1;
    if (plainAt(at + skip) === "να") return null;
    const { name: avoid, end } = nameAfter(words, at + skip, greek);
    if (avoid === null) return null;
    const before = nameBefore(words, plainAt(at - 1) === "rather" ? at - 1 : at, greek);
    return { kind: "swap", use: before ?? nextUse(words, end, greek), avoid };
  }
  if (!is(word, lexicon.NOT)) return null;
  const { name: avoid, end } = nameAfter(words, at + 1, greek);
  if (avoid === null || isMark(words[at + 1])) return null;
  const joined = ["and", "και", "but", "αλλα"].includes(plainAt(at - 1) ?? "") ? at - 1 : at;
  const before = nameBefore(words, joined, greek);
  const isFirst = words.slice(0, at).every(isMark);
  if (before === null && !isFirst) return null;
  return { kind: "swap", use: before ?? nextUse(words, end, greek), avoid };
}

/** `I would rather have A than B`, `A rather than B`. */
const saysRather = (words: readonly Word[], at: number): boolean =>
  words.slice(0, at).some((word) => word.plain === "rather");

/** What the rest of the sentence names in place of the wrong thing: `…, take pnpm`, `… but pnpm`, `…, pnpm`. */
function nextUse(words: readonly Word[], from: number, greek: boolean): string | null {
  let at = from;
  while (at < words.length) {
    const word = words[at] as Word;
    const leads =
      isMark(word) || is(word, lexicon.USE) || is(word, lexicon.ONLY) || LEADS.has(word.plain);
    if (!leads && !is(word, lexicon.FILLERS)) return null;
    if (canBeName(words[at + 1]) || is(words[at + 1], lexicon.ARTICLES)) {
      const next = words[at + 1] as Word;
      if (leads && !is(next, lexicon.NOT)) return nameAfter(words, at + 1, greek).name;
    }
    at += 1;
  }
  return null;
}

const LEADS: ReadonlySet<string> = new Set([
  "but",
  "αλλα",
  "we",
  "κανε",
  "κανουμε",
  "with",
  "με",
  "to",
]);

function forbiddenAt(words: readonly Word[], at: number, greek: boolean): Wish | null {
  const word = words[at] as Word;
  const isPair = is(word, lexicon.BEFORE_NOT) && words[at + 1]?.plain === "not";
  if (!isPair && !is(word, lexicon.FORBIDS)) return null;
  // `Πότε` asks for the time. Only the accent tells it from `ποτέ`.
  if (word.text.normalize("NFC").toLowerCase() === "πότε") return null;
  let verb = at + (isPair ? 2 : 1);
  while (PASSED.has(words[verb]?.plain ?? "")) verb += 1;
  const isBare = word.plain === "never" || word.plain === "ποτε";
  if (is(words[verb], lexicon.TOUCH)) {
    const path = words.slice(verb + 1).find(isPath) ?? words.slice(0, at).find(isPath);
    return path === undefined ? null : { kind: "leave", path: path.text };
  }
  // `Να μη χρησιμοποιούν npm` speaks of others.
  if (/ουνε?$/u.test(words[verb]?.plain ?? "")) return null;
  const uses = is(words[verb], lexicon.USE);
  if (!uses && !(isBare && words[verb]?.kind !== "mark" && canBeName(words[verb]))) return null;
  const { name: avoid, end } = nameAfter(words, uses ? verb + 1 : verb, greek);
  return avoid === null ? null : { kind: "swap", use: nextUse(words, end, greek), avoid };
}

/** Small words between a ban and its verb: `μην το ξαναλλάξεις`, `do not ever touch`. */
const PASSED: ReadonlySet<string> = new Set([
  "ever",
  "again",
  "you",
  "το",
  "τα",
  "τον",
  "την",
  "μου",
  "μασ",
  "μη",
  "μην",
  "ξανα",
  "παλι",
]);

function onlyAt(words: readonly Word[], at: number): Wish | null {
  if (!is(words[at], lexicon.ONLY)) return null;
  const near = [words[at - 1], words[at + 1]].some((word) => is(word, lexicon.TOUCH));
  const path = words
    .slice(at + 1)
    .find((word) => !is(word, lexicon.TOUCH) && !is(word, lexicon.ARTICLES));
  return near && isPath(path) ? { kind: "only", path: path.text } : null;
}

/** `Leave X alone`, `άσε το X ήσυχο`. */
function leaveAt(words: readonly Word[], at: number): Wish | null {
  const isAsked = ["leave", "keep", "ασε", "αφησε"].includes(words[at]?.plain ?? "");
  const rest = words.slice(at + 1);
  const path = rest.find(isPath);
  const alone = rest.some((word) => ALONE.has(word.plain));
  return isAsked && alone && path !== undefined ? { kind: "leave", path: path.text } : null;
}

const ALONE: ReadonlySet<string> = new Set(["alone", "untouched", "ησυχο", "ησυχη", "ωσ", "οπωσ"]);

function withoutAt(words: readonly Word[], at: number, greek: boolean): Wish | null {
  if (!is(words[at], lexicon.WITHOUT)) return null;
  const { name } = nameAfter(words, at + 1, greek);
  return name === null ? null : { kind: "without", avoid: name };
}

function limitAt(words: readonly Word[], at: number): Wish | null {
  for (const phrase of lexicon.AT_MOST) {
    const length = phraseAt(words, at, phrase);
    const number = words[at + length];
    const unit = lexicon.UNITS[words[at + length + 1]?.plain ?? ""];
    const count = lexicon.NUMBERS[number?.plain ?? ""] ?? Number(number?.text);
    if (length === 0 || unit === undefined || !Number.isInteger(count) || count > 9_999) continue;
    return count > 0 ? { kind: "at_most", count, unit } : null;
  }
  return null;
}

/** `Use X`, `I wanted X`. Only a name by its look counts after a wish, because everything can be wanted. */
function useAt(words: readonly Word[], at: number, greek: boolean): Wish | null {
  const wanted = Math.max(0, ...lexicon.SHOULD_HAVE.map((phrase) => phraseAt(words, at, phrase)));
  if (wanted > 0) {
    const { name } = nameAfter(words, at + wanted, greek);
    return name === null || name.split(" ").length > 1 ? null : { kind: "use", use: name };
  }
  const isWanted = is(words[at], lexicon.WANT);
  if (!isWanted && !is(words[at], lexicon.USE)) return null;
  const before = words.slice(Math.max(0, at - 3), at);
  if (before.some((word) => is(word, lexicon.FORBIDS) || is(word, lexicon.NOT))) return null;
  const { name } = nameAfter(words, at + 1, greek);
  const next = words.slice(at + 1).find((word) => canBeName(word));
  if (name === null || next === undefined) return null;
  const looks = greek ? looksLikeName(next) : next.kind === "name" || name.split(" ").length <= 2;
  return looks && (!isWanted || name.split(" ").length === 1) ? { kind: "use", use: name } : null;
}

/** `Stop using jest. We use vitest.` is one wish, and a name that is already in a swap says nothing new. */
function joined(wishes: readonly Wish[]): Wish[] {
  const uses = wishes.flatMap((wish) => (wish.kind === "use" ? [wish.use] : []));
  const swaps = wishes.flatMap((wish) => (wish.kind === "swap" ? [wish] : []));
  if (swaps.length === 0) return [...wishes];
  const others = wishes.filter((wish) => wish.kind !== "use" && wish.kind !== "swap");
  const seen = new Set<string>();
  const complete = swaps.flatMap((swap) => {
    const other = uses.find((use) => use !== swap.avoid) ?? null;
    const use = swap.use ?? (swaps.length === 1 ? other : null);
    if (seen.has(swap.avoid)) return [];
    seen.add(swap.avoid);
    return [{ ...swap, use }];
  });
  return [...complete, ...others];
}
