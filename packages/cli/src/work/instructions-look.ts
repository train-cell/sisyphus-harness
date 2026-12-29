/**
 * What in the files for the AI costs in every request and helps little (plan §2: every token pays rent). By rules and without a model: a sentence
 * that is said twice, two orders against each other, a name of something that is not there. What a rule cannot know is not said.
 */
import { estimate } from "@harness/tools";
import { sameAs } from "../names.ts";

export interface WordsFile {
  readonly path: string;
  readonly text: string;
  /** It stands in front of every request. A skill does not: the model reads it when it needs it. */
  readonly isAlways: boolean;
}

export interface Place {
  readonly path: string;
  /** From 1. */
  readonly line: number;
}

export interface WordsFinding extends Place {
  /** `twice`, `against` each other, `gone` (named and not there), `unseen` (too much from here on), `unlisted` (a skill that the list has no room for). */
  readonly kind: "twice" | "against" | "gone" | "unseen" | "unlisted";
  readonly text: string;
  /** Where the other one stands, with its words when they are others. */
  readonly other: (Place & { readonly text: string }) | null;
  /** What each request would save. Only of what is said twice. */
  readonly tokens: number;
}

/** What is there, as far as the rules ask. */
export interface There {
  readonly has: (path: string) => boolean;
  /** The scripts of `package.json`, or null without one. */
  readonly scripts: ReadonlySet<string> | null;
}

interface Sentence extends Place {
  readonly text: string;
  readonly isAlways: boolean;
  /** Its words, small, without accents, marks and signs. */
  readonly words: readonly string[];
}

const LONG_ENOUGH = { words: 4, letters: 20 };

export function lookAtWords(files: readonly WordsFile[], there: There): WordsFinding[] {
  const all = files.flatMap(sentencesOf);
  return [
    ...twiceIn(all),
    ...againstIn(all.filter(({ isAlways }) => isAlways)),
    ...files.filter(({ isAlways }) => isAlways).flatMap((file) => goneIn(file, there)),
  ];
}

/** The lines of a text that say something: no code, no heading, no line of a table's frame and no head of a skill. */
function* linesOf(text: string): Generator<readonly [number, string]> {
  let fence: string | null = null;
  const lines = text.split(/\r?\n/u);
  const head = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  for (const [at, line] of lines.entries()) {
    if (at <= head) continue;
    const mark = /^\s*(```|~~~)/u.exec(line)?.[1] ?? null;
    if (mark !== null && (fence === null || fence === mark)) fence = fence === null ? mark : null;
    else if (fence === null && !/^\s*(?:#|<!--|\|?\s*:?-{3})/u.test(line)) yield [at + 1, line];
  }
}

function sentencesOf({ path, text, isAlways }: WordsFile): Sentence[] {
  return [...linesOf(text)].flatMap(([line, said]) =>
    said
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, "")
      .split(/(?<=[.!?;·])\s+/u)
      .map((one) => ({ path, line, isAlways, text: one.trim(), words: wordsOf(one) }))
      .filter(({ words }) => words.length > 0),
  );
}

const wordsOf = (text: string): string[] =>
  sameAs(text)
    .replace(/['’]/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** The same sentence in two places, of which one stands in front of every request. */
function twiceIn(all: readonly Sentence[]): WordsFinding[] {
  const first = new Map<string, Sentence>();
  const found: WordsFinding[] = [];
  // Those in front of every request first: that is where a second one costs.
  for (const one of [...all].sort((a, b) => Number(b.isAlways) - Number(a.isAlways))) {
    const key = one.words.join(" ");
    if (one.words.length < LONG_ENOUGH.words || key.length < LONG_ENOUGH.letters) continue;
    const before = first.get(key);
    if (before === undefined) first.set(key, one);
    else if (before.isAlways) {
      // With a skill the one in front of every request is the one that can go.
      const [goes, stays] = one.isAlways ? [one, before] : [before, one];
      found.push({
        kind: "twice",
        ...placed(goes),
        other: placed(stays),
        tokens: estimate(goes.text),
      });
    }
  }
  return found;
}

const NO = new Set(
  "never not dont doesnt no avoid without cannot cant mustnt ποτε μη μην δεν οχι αποφευγε χωρις".split(
    " ",
  ),
);
/** They make an order stronger or are its beginning, and change nothing of what it is about. */
const ROUND = new Set(
  "always must should shall please do does you we to be the a an with με παντα πρεπει να θα το τα η ο οι τη την τον".split(
    " ",
  ),
);
/** Only beside one of these a number is a limit. The number of a chapter is none. */
const LIMIT = new Set(
  "most least maximum minimum max min limit under below over above than πολυ λιγοτερο ανω κατω οριο μεχρι".split(
    " ",
  ),
);
/** Of each of these kinds one thing has one: a comment is in one language, a line has one indent. */
const ONE_OF = [
  "english greek german french spanish italian portuguese dutch turkish russian chinese japanese αγγλικα ελληνικα γερμανικα γαλλικα ισπανικα ιταλικα τουρκικα ρωσικα κινεζικα ιαπωνικα",
  "tabs spaces",
].map((kind) => new Set(kind.split(" ")));
/** The word right before a choice. "The Greek guide" is a thing that is there, and the English one can stand beside it. */
const CHOOSES = new Set(
  "in with use using prefer only write speak στα με μονο γραφε γραφεις μιλα".split(" "),
);

function againstIn(all: readonly Sentence[]): WordsFinding[] {
  const orders = new Map<string, { readonly one: Sentence; readonly isNo: boolean }>();
  const choices = new Map<string, { readonly one: Sentence; readonly chosen: string }>();
  const limits = new Map<string, { readonly one: Sentence; readonly numbers: string }>();
  const found: WordsFinding[] = [];
  const add = (one: Sentence, other: Sentence) =>
    found.push({ kind: "against", ...placed(one), other: placed(other), tokens: 0 });
  for (const one of all) {
    const isNo = one.words.filter((word) => NO.has(word)).length % 2 === 1;
    const about = one.words.filter((word) => !NO.has(word) && !ROUND.has(word)).join(" ");
    if (about.length >= 4) {
      const before = orders.get(about);
      if (before === undefined) orders.set(about, { one, isNo });
      else if (before.isNo !== isNo) add(one, before.one);
    }
    const wish = isNo ? null : choiceIn(one.words);
    if (wish !== null) {
      const before = choices.get(wish.about);
      if (before === undefined) choices.set(wish.about, { one, chosen: wish.chosen });
      else if (before.chosen !== wish.chosen) add(one, before.one);
    }
    const numbers = one.words.filter((word) => /^\d+$/u.test(word)).join(" ");
    if (numbers === "" || !one.words.some((word) => LIMIT.has(word))) continue;
    const frame = one.words.map((word) => (/^\d+$/u.test(word) ? "#" : word)).join(" ");
    const before = limits.get(frame);
    if (before === undefined) limits.set(frame, { one, numbers });
    else if (before.numbers !== numbers) add(one, before.one);
  }
  return found;
}

/** The one word of a kind that an order chooses, and what the rest of it is about. A word alone is a line of a list and no order. */
function choiceIn(
  words: readonly string[],
): { readonly about: string; readonly chosen: string } | null {
  for (const [at, kind] of ONE_OF.entries()) {
    const [chosen, ...more] = words.filter((word) => kind.has(word));
    if (chosen === undefined || more.length > 0) continue;
    if (!CHOOSES.has(words[words.indexOf(chosen) - 1] ?? "")) continue;
    const rest = words.filter((word) => !kind.has(word) && !ROUND.has(word));
    if (rest.length > 0) return { about: `${at} ${rest.join(" ")}`, chosen };
  }
  return null;
}

const placed = ({ path, line, text }: Sentence) => ({ path, line, text });

function goneIn({ path, text }: WordsFile, { has, scripts }: There): WordsFinding[] {
  const found: WordsFinding[] = [];
  const folder = path.split("/").slice(0, -1).join("/");
  for (const [line, said] of linesOf(text)) {
    const add = (name: string) =>
      found.push({ kind: "gone", path, line, text: name, other: null, tokens: 0 });
    for (const [, tick, link] of said.matchAll(/`([^`\n]+)`|\]\(([^)\s]+)\)/gu)) {
      const script = /^(?:npm|pnpm|yarn|bun) run ([\w:.-]+)$/u.exec(tick ?? "")?.[1];
      if (script !== undefined) {
        if (scripts !== null && !scripts.has(script)) add(tick ?? "");
        continue;
      }
      const name = (tick ?? link ?? "").replace(/#.*$/u, "");
      if (!isPath(name, link !== undefined, has)) continue;
      const own = name.replace(/^\.\//u, "").replace(/\/$/u, "");
      if (!has(own) && !has(folder === "" ? own : `${folder}/${own}`)) add(name);
    }
  }
  return found;
}

/** Whether these signs are surely the name of a file or a folder of the project. A branch, a package, a kind of a file and a pattern are not. */
function isPath(name: string, isLink: boolean, has: There["has"]): boolean {
  if (!/^(?:\.\/)?[\p{L}\p{N}_.][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}_.-]+)*\/?$/u.test(name))
    return false;
  if (name.startsWith("..") || (!isLink && !name.includes("/"))) return false;
  const [top = "", ...rest] = name.replace(/^\.\//u, "").split("/");
  if (name.endsWith("/") || name.startsWith("./")) return true;
  return /\.\p{L}[\p{L}\p{N}]{0,7}$/u.test(name) || (rest.length > 0 && has(top));
}
