/** Rows of a name and what is known about it: in a frame beside the boulder, or bare. */
import { cells, fit, type Look, lettersOf } from "../show/look.ts";
import { plainOf } from "../tui/theme.ts";

export interface Row {
  readonly name: string;
  readonly text: string;
  /** The text says it in words. The color only makes it easier to find. */
  readonly tone?: "good" | "bad" | "warn" | "quiet";
}

/** So few columns are no place for words. */
const LEAST = 8;

/** Rows with their names in a column of their own, or above the words where there is no room for that. No line is longer than `width`. */
export function rowLines(rows: readonly Row[], width: number, look: Look): string[] {
  const names = Math.max(0, ...rows.map(({ name }) => cells(name))) + 2;
  const room = width - names;
  if (room < LEAST)
    return rows.flatMap(({ name, text, tone }) => [
      ...cut(name, width).map(look.quiet),
      ...broken(text, width).map((line) => (tone === undefined ? line : look[tone](line))),
    ]);
  return rows.flatMap(({ name, text, tone }) =>
    broken(text, room).map((line, at) => {
      const before = (at === 0 ? name : "").padEnd(names);
      return `${look.quiet(before)}${tone === undefined ? line : look[tone](line)}`;
    }),
  );
}

export function card(title: string, rows: readonly Row[], width: number, look: Look): string[] {
  const room = width - 4;
  const side = look.amber("│");
  const body = rowLines(rows, room, look).map((line) => {
    const free = Math.max(0, room - cells(plainOf(line)));
    return `${side} ${line}${" ".repeat(free)} ${side}`;
  });
  const head = fit(title, width - 6);
  return [
    look.amber(`╭─ ${head} ${"─".repeat(Math.max(0, width - 5 - cells(head)))}╮`),
    ...body,
    look.amber(`╰${"─".repeat(width - 2)}╯`),
  ];
}

/**
 * Words in lines. A word that is longer than a line, such as a path, goes on in the next one. The spaces before a line stay, because in a
 * script they count.
 */
export function broken(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => {
    const before = /^ */.exec(line)?.[0] ?? "";
    // So much of nothing would leave no place for the words.
    if (before.length > width / 2) return cut(line, width);
    const room = width - before.length;
    return inLines(line.slice(before.length), room).map((part) =>
      part === "" ? "" : before + part,
    );
  });
}

/** The words of one line. What is left of a long word is the beginning of the next line, and the words go on behind it. */
function inLines(text: string, room: number): string[] {
  const lines: string[] = [];
  let open: string | null = null;
  for (const word of text.split(" ")) {
    const next: string = open === null ? word : `${open} ${word}`;
    if (cells(next) <= room) {
      open = next;
      continue;
    }
    if (open !== null) lines.push(open);
    const pieces = cut(word, room);
    open = pieces.pop() ?? "";
    lines.push(...pieces);
  }
  return [...lines, open ?? ""].map((line) => line.trimEnd());
}

/** Pieces that fit, cut between two letters. */
function cut(line: string, width: number): string[] {
  const lines: string[] = [];
  let open = "";
  let used = 0;
  for (const letter of lettersOf(line, width)) {
    const size = cells(letter);
    if (used + size > width) {
      lines.push(open);
      [open, used] = ["", 0];
    }
    open += letter;
    used += size;
  }
  return [...lines, open];
}
