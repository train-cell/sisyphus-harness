/**
 * Comments on lines (plan §7.7 "Comments"). They wait in this window until the person sends them, all together, and then they are one precise
 * instruction: each with its file, its line, the line itself, and what should happen there.
 */
import { create } from "zustand";
import type { PreviewWords } from "./texts.ts";

export interface Place {
  readonly path: string;
  /** What the instruction calls it, when it is no file: an answer of the agent, for example its plan. */
  readonly called?: string | undefined;
  readonly line: number;
  /** The line stands in the version before the changes, because the changes have taken it out. */
  readonly isBefore: boolean;
  /** The line as the person has seen it. The file can be another one when somebody reads the comment. */
  readonly quote: string;
}
export interface Comment extends Place {
  readonly id: string;
  readonly text: string;
}

interface Comments {
  /** By what they are about: a session, or a project. */
  readonly of: Readonly<Record<string, readonly Comment[]>>;
  readonly add: (topic: string, place: Place, text: string) => void;
  readonly drop: (topic: string, ids: ReadonlySet<string>) => void;
}

const NONE: readonly Comment[] = [];

export const useAllComments = create<Comments>()((set) => ({
  of: {},
  add: (topic, place, text) =>
    set(({ of }) => {
      const comment = { ...place, text: text.trim(), id: crypto.randomUUID() };
      return { of: { ...of, [topic]: [...(of[topic] ?? NONE), comment] } };
    }),
  drop: (topic, ids) =>
    set(({ of }) => ({
      of: { ...of, [topic]: (of[topic] ?? NONE).filter(({ id }) => !ids.has(id)) },
    })),
}));

export const useComments = (topic: string): readonly Comment[] =>
  useAllComments(({ of }) => of[topic] ?? NONE);

const LONGEST_QUOTE = 300;

/** A line of code between marks that it does not have itself. */
function quoted(line: string): string {
  const text = line.trim();
  const shown = text.length > LONGEST_QUOTE ? `${text.slice(0, LONGEST_QUOTE)}…` : text;
  const longest = Math.max(0, ...[...shown.matchAll(/`+/g)].map(([marks]) => marks.length));
  const marks = "`".repeat(longest + 1);
  return longest === 0 ? `${marks}${shown}${marks}` : `${marks} ${shown} ${marks}`;
}

/** The instruction, file by file and from the top to the bottom, whatever the order in which they were written. */
export function instructionOf(comments: readonly Comment[], words: PreviewWords): string {
  const sorted = [...comments].sort(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line,
  );
  const items = sorted.map(({ path, called, line, isBefore, quote, text }, at) => {
    const place = words.at(called ?? path, line, isBefore);
    const lines = text.split("\n").map((one) => `   ${one}`);
    return [`${at + 1}. ${place}${quote.trim() === "" ? "" : `: ${quoted(quote)}`}`, ...lines].join(
      "\n",
    );
  });
  return [words.intro, "", ...items].join("\n");
}
