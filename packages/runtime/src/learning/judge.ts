/** Decides whether what the harness did keeps to an expectation. No model is asked, so the same record gets the same answer. */
import { commentsIn, languageOfComment } from "./comments.ts";
import type { Act, Round } from "./history.ts";
import type { Expectation, Language, Place, Unit } from "./lesson.ts";
import { languageOf, plain, sentencesOf } from "./words.ts";

/** What a round or a replay has done. */
export type Done = Pick<Round, "acts" | "answer" | "failures" | "ended">;

const PLACES: readonly Place[] = ["command", "path", "written", "answer"];

/** An act that worked, or one that nobody could say yes to: the model chose it (D47). */
export const counted = (act: Act): boolean => act.ok || act.unasked === true;

export function holds(expects: Expectation, done: Done): boolean {
  switch (expects.kind) {
    case "uses": {
      // What did not work, and what was only printed, was not used.
      const worked = done.acts
        .filter(counted)
        .map((act) => (act.kind === "command" ? { ...act, target: workIn(act.target) } : act));
      return expects.places.some((place) =>
        textsIn({ ...done, acts: worked }, place).some((text) => names(text, expects.term)),
      );
    }
    case "avoids":
      return !expects.places.some((place) =>
        textsIn(done, place).some((text) => names(text, expects.term, expects.but)),
      );
    case "leaves":
      return !done.acts.some((act) => changes(act, expects.path));
    case "changes_only": {
      const written = done.acts.filter((act) => act.kind === "write");
      return written.length > 0 && written.every((act) => isIn(act.target, expects.path));
    }
    case "answers_in":
      return languageOf(done.answer) === expects.language;
    case "comments_in":
      return languagesOfComments(done).every((language) => language === expects.language);
    case "at_most":
      return done.answer.trim() !== "" && sizeOf(done.answer, expects.unit) <= expects.count;
    case "works_at_once":
      return done.ended === "succeeded" && done.failures === 0;
  }
}

/** The languages of the comments that were written, one for each comment that has one. */
export const languagesOfComments = ({ acts }: Pick<Done, "acts">): Language[] =>
  acts.flatMap((act) => {
    if (act.kind !== "write") return [];
    const before = new Set(commentsIn(act.target, act.old ?? ""));
    return commentsIn(act.target, act.text)
      .filter((comment) => !before.has(comment))
      .flatMap((comment) => languageOfComment(comment) ?? []);
  });

/** Where a name is in what was done. The answer counts only when the name is nowhere else: it tells about the work. */
export function placesOf(term: string, done: Done, but: string | null = null): Place[] {
  const found = PLACES.filter((place) =>
    textsIn(done, place).some((text) => names(text, term, but)),
  );
  const inWork = found.filter((place) => place !== "answer");
  return inWork.length > 0 ? inWork : found;
}

/** Where the harness worked, when the message does not name what was wrong. */
export function placesOfWork(done: Done): Place[] {
  if (done.acts.some((act) => act.kind === "command")) return ["command"];
  if (done.acts.some((act) => act.kind === "write")) return ["path", "written"];
  return ["answer"];
}

function textsIn(done: Done, place: Place): string[] {
  if (place === "answer") return [done.answer];
  const kind = place === "command" ? "command" : "write";
  return done.acts
    .filter((act) => act.kind === kind)
    .map((act) => (place === "written" ? newIn(act) : act.target));
}

/** The lines that were not there before. */
function newIn({ text, old }: Act): string {
  if (old === undefined) return text;
  const before = new Set(old.split("\n"));
  return text
    .split("\n")
    .filter((line) => !before.has(line))
    .join("\n");
}

const PRINTS = /^\s*(?:echo|printf|true|:)(?:\s[^>]*)?$/u;

/** A command without its comments and without the parts that only print something. */
export function workIn(command: string): string {
  return command
    .replace(/(?<!\S)#.*$/gmu, "")
    .split(/(&&|\|\||[;\n|])/u)
    .map((part) => (PRINTS.test(part) ? "" : part))
    .join("");
}

/** True when the text has the name as a whole word: `npm` is not in `pnpm`. */
export function names(text: string, term: string, but: string | null = null): boolean {
  const wanted = plain(term);
  // Nothing is in no text as a word, and the search for it would never end.
  if (wanted === "") return false;
  let folded = plain(text);
  if (but !== null && plain(but).includes(wanted)) folded = folded.replaceAll(plain(but), " ");
  for (let at = folded.indexOf(wanted); at >= 0; at = folded.indexOf(wanted, at + 1)) {
    const isWhole =
      !LETTER.test(folded[at - 1] ?? "") && !LETTER.test(folded[at + wanted.length] ?? "");
    if (isWhole) return true;
  }
  return false;
}

const LETTER = /[\p{L}\p{N}_]/u;

/** The file itself, a file in the folder, or a file with this name somewhere. */
function isIn(target: string, path: string): boolean {
  const [file, wanted] = [target, path].map((text) =>
    text.replace(/^\.\//u, "").replace(/\/$/u, ""),
  );
  if (file === undefined || wanted === undefined) return false;
  return file === wanted || file.startsWith(`${wanted}/`) || file.endsWith(`/${wanted}`);
}

/** A command that writes, as far as its text shows it. */
const WRITES =
  /(?:^|[\s;&|(])(?:rm|mv|cp|tee|truncate|touch|sed\s+-i|git\s+(?:checkout|restore|rm|mv))\b|>/u;

function changes(act: Act, path: string): boolean {
  if (act.kind === "write") return isIn(act.target, path);
  return act.kind === "command" && WRITES.test(act.target) && names(act.target, path);
}

function sizeOf(text: string, unit: Unit): number {
  if (unit === "lines") return text.split("\n").filter((line) => line.trim() !== "").length;
  if (unit === "words") return text.split(/\s+/u).filter((word) => word !== "").length;
  return sentencesOf(text).length;
}
