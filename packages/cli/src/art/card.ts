/** Rows of a name and what is known about it: in a frame beside the boulder, or bare. */
import { cells, fit, type Look, wrapped } from "../show/look.ts";
import { plainOf } from "../tui/theme.ts";

export interface Row {
  readonly name: string;
  readonly text: string;
  /** The text says it in words. The color only makes it easier to find. */
  readonly tone?: "good" | "bad" | "warn" | "quiet";
}

/** Rows with their names in a column of their own. No line is longer than `width`. */
export function rowLines(rows: readonly Row[], width: number, look: Look): string[] {
  const names = Math.max(0, ...rows.map(({ name }) => cells(name))) + 2;
  // On a narrow terminal a long name would take the room of the words.
  const room = Math.max(8, width - names);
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
    return wrapped(line.slice(before.length), room)
      .split("\n")
      .flatMap((part) => cut(part, room))
      .map((part) => (part === "" ? "" : before + part));
  });
}

/** Pieces that fit, cut between two letters. */
function cut(line: string, width: number): string[] {
  const lines: string[] = [];
  let open = "";
  for (const { segment } of letters.segment(line)) {
    if (cells(open + segment) > width) {
      lines.push(open);
      open = "";
    }
    open += segment;
  }
  return [...lines, open];
}

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
