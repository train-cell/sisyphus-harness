/**
 * The files of a question with their lines, as a terminal shows them (D240). Every file has its name and its counts, and what is not there is said, in
 * the language of the person.
 */
import type { FileAsked } from "@harness/tools";
import type { Language } from "../history/language.ts";
import { diffLines } from "../tui/blocks.ts";
import type { FileChange } from "../tui/changes.ts";
import type { Look } from "./look.ts";
import { everySignInALine } from "./signs.ts";
import { exact } from "./spoken.ts";

interface Words {
  readonly how: Readonly<Record<"new" | "changed", string>>;
  readonly why: Readonly<Record<NonNullable<FileAsked["why"]>, string>>;
  readonly missing: (count: number) => string;
  readonly partial: (count: number) => string;
  readonly more: (count: number) => string;
}

const WORDS: Readonly<Record<Language, Words>> = {
  en: {
    how: { new: "new", changed: "changed" },
    why: {
      too_large: "it is too large to be shown here",
      private: "it may hold keys, so it is not shown",
    },
    missing: (count) =>
      count === 1 ? "1 more line is not shown here" : `${count} more lines are not shown here`,
    partial: (count) =>
      count === 1
        ? "1 line is not whole: a key is covered in it, or it is too long"
        : `${count} lines are not whole: a key is covered in them, or they are too long`,
    more: (count) => (count === 1 ? "… and 1 more line" : `… and ${count} more lines`),
  },
  el: {
    how: { new: "νέο", changed: "αλλάζει" },
    why: {
      too_large: "είναι πολύ μεγάλο για να φανεί εδώ",
      private: "μπορεί να έχει κλειδιά, γι' αυτό δεν φαίνεται",
    },
    missing: (count) =>
      count === 1 ? "1 γραμμή ακόμα δεν φαίνεται εδώ" : `${count} γραμμές ακόμα δεν φαίνονται εδώ`,
    partial: (count) =>
      count === 1
        ? "1 γραμμή δεν είναι ολόκληρη: καλύπτεται ένα κλειδί ή είναι πολύ μεγάλη"
        : `${count} γραμμές δεν είναι ολόκληρες: καλύπτεται κλειδί ή είναι πολύ μεγάλες`,
    more: (count) => (count === 1 ? "… και 1 γραμμή ακόμα" : `… και ${count} γραμμές ακόμα`),
  },
};

const wordsOf = ({ language }: Pick<Look, "language">): Words => WORDS[language ?? "en"];

/** Why a file is not all there, or nothing. */
function lessOf({ why, missing, partial }: FileAsked, words: Words): string[] {
  return [
    ...(why === null ? [] : [words.why[why]]),
    ...(missing === 0 ? [] : [words.missing(missing)]),
    ...(partial === 0 ? [] : [words.partial(partial)]),
  ];
}

/** The same file for a surface that draws changes. */
export function changeOf(file: FileAsked, look: Pick<Look, "language">): FileChange {
  const less = lessOf(file, wordsOf(look));
  return {
    path: file.path,
    how: file.before_sha256 === null ? "new" : "changed",
    added: file.added ?? 0,
    removed: file.removed ?? 0,
    lines: file.lines,
    why: less.length === 0 ? null : less.join("; "),
  };
}

/** So many lines stand beside a question. Whoever wants the rest asks for it. */
export const FIRST_LINES = 40;

/** Whether the first lines are not all of them. */
export const hasMore = (files: readonly FileAsked[]): boolean =>
  files.reduce((sum, { lines }) => sum + lines.length, 0) > FIRST_LINES;

/** `most`: so many lines of all files together, and then how many more there are. */
export function filesText(files: readonly FileAsked[], look: Look, most = Infinity): string {
  const words = wordsOf(look);
  let room = most;
  let left = 0;
  const rows = files.flatMap((file) => {
    const { path, before_sha256, added, removed, lines } = file;
    const how = words.how[before_sha256 === null ? "new" : "changed"];
    const counts = added === null || removed === null ? "" : `  +${added} −${removed}`;
    const shown = lines.slice(0, room);
    room -= shown.length;
    left += lines.length - shown.length;
    return [
      `${look.strong(everySignInALine(path))}  ${look.quiet(`${how}${counts}`)}`,
      ...diffLines(shown, look, 2),
      ...lessOf(file, words).map((text) => `  ${look.warn(`! ${text}`)}`),
    ];
  });
  if (left > 0) rows.push(look.quiet(words.more(left)));
  const whole = rows.join("\n");
  return look.speaks === true ? exact(whole) : whole;
}
