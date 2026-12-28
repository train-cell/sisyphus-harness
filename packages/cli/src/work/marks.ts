/** Comments that a person writes for the model into a file: they end in `AI!` (do this), `AI?` (answer this) or `AI` (know this) (f-more §1). */
import { visible } from "@harness/tools/text";

export interface Mark {
  readonly kind: "do" | "ask" | "note";
  /** What the comment says, without its signs and in one line. */
  readonly words: string;
  /** Its lines in the file, from 1. */
  readonly first: number;
  readonly last: number;
  /** The same lines as they stand there, without signs that act in a terminal. */
  readonly lines: readonly string[];
}

/** A mark with the file in which it stands. */
export interface Placed extends Mark {
  readonly path: string;
}

/** So many lines of the same comment above the mark belong to it. */
const MOST_ABOVE = 10;
const MOST_LETTERS = 400;

/** Two signs are of a comment wherever they stand. The others are so only after a space, and with one behind them. */
const STRONG = /(?<![:\w"'`/])\/\/+|\{?\/\*+|<!--/gu;
const WEAK = /(?<=^|\s)(?:#+|--+|;+|%+)(?=\s|AI)/gu;
/** A line that is nothing but a comment, or a part of one that has several lines. */
const ONLY = /^\s*(?:\/\/+|\{?\/\*+|<!--|(?:\*|#+|--+|;+|%+)(?=\s|AI|$))/u;
const END = /\s*(?:\*+\/\}?|-->)?\s*$/u;
const MARK = /(?:^|\s)AI([!?]?)$/u;
const KINDS = { "!": "do", "?": "ask", "": "note" } as const;

export function marksIn(text: string): Mark[] {
  const lines = text.split(/\r\n|\r|\n/u);
  const found: Mark[] = [];
  for (const [at, line] of lines.entries()) {
    // Most lines end here.
    if (!/\bAI[!?]?\s*(?:\*+\/\}?|-->)?\s*$/u.test(line)) continue;
    const said = commentIn(line);
    const [, sign] = MARK.exec(said ?? "") ?? [];
    if (said === null || sign === undefined) continue;
    let first = at;
    if (ONLY.test(line)) {
      const floor = Math.max((found.at(-1)?.last ?? 0) - 1, at - MOST_ABOVE - 1, -1);
      while (first - 1 > floor && ONLY.test(lines[first - 1] ?? "")) first -= 1;
    }
    const above = lines.slice(first, at).map((one) => commentIn(one) ?? "");
    const words = [...above, said.replace(MARK, "")].map((one) => one.trim()).filter(Boolean);
    if (words.length === 0) continue;
    found.push({
      kind: KINDS[sign as keyof typeof KINDS],
      words: shown(words.join(" ")),
      ...{ first: first + 1, last: at + 1 },
      lines: lines.slice(first, at + 1).map(shown),
    });
  }
  return found;
}

const shown = (text: string): string => {
  const letters = [...visible(text)];
  return letters.length <= MOST_LETTERS
    ? letters.join("")
    : `${letters.slice(0, MOST_LETTERS).join("")}…`;
};

/** What the comment of a line says, without the signs around it. Null when the line has none. */
function commentIn(line: string): string | null {
  const [whole] = ONLY.exec(line) ?? [];
  if (whole !== undefined) return line.slice(whole.length).replace(END, "").trim();
  const sign = [...line.matchAll(STRONG)].at(-1) ?? [...line.matchAll(WEAK)].at(-1);
  if (sign === undefined) return null;
  return line
    .slice(sign.index + sign[0].length)
    .replace(END, "")
    .trim();
}

/** The same comment has the same key, wherever in its file it stands now. */
export const keyOf = ({ kind, lines }: Mark): string => `${kind}\n${lines.join("\n").trim()}`;

export const placeOf = ({ path, first, last }: Placed): string =>
  `${visible(path)}:${first === last ? first : `${first}-${last}`}`;

/** What a person sees when a mark is found: the line in which it ends, which an editor can open. */
export const foundText = ({ path, last, words }: Placed): string =>
  `${visible(path)}:${last}  ${words}`;

const listed = (marks: readonly Placed[]): string =>
  marks.map((mark) => `${placeOf(mark)}\n${mark.lines.join("\n")}`).join("\n\n");

/** The goal of a task that begins with marks. Its first words are the name of the conversation in every list. */
export function goalOf(marks: readonly Placed[]): string {
  const [orders, questions, notes] = (["do", "ask", "note"] as const).map((kind) =>
    marks.filter((mark) => mark.kind === kind),
  ) as [Placed[], Placed[], Placed[]];
  const parts =
    orders.length > 0
      ? [
          `Do what ${orders.length === 1 ? "this comment asks" : "these comments ask"}: ${orders.map(({ words }) => words).join(" · ")}`,
          `The person has just written ${orders.length === 1 ? "it" : "them"} into the project, for you:`,
          listed(orders),
          "Read the file around each comment first. When its work is done, take the comment out of the file. Where the code needs a comment there, leave one that says what the code does now, without the mark AI!.",
          ...(questions.length === 0
            ? []
            : [
                "Answer these too, in your last words. Leave the comments as they are:",
                listed(questions),
              ]),
        ]
      : [
          `Answer ${questions.length === 1 ? "this comment" : "these comments"}: ${questions.map(({ words }) => words).join(" · ")}`,
          `The person has just written ${questions.length === 1 ? "it" : "them"} into the project, for you:`,
          listed(questions),
          "Read the file around each comment first. Change nothing: the answer is what you say, in the language of the comment.",
        ];
  if (notes.length > 0)
    parts.push(
      `These end in AI alone. They are there for you to know, and ask for nothing by themselves${orders.length === 0 ? "" : ". Take the mark AI off them when the work is done"}:`,
      listed(notes),
    );
  return parts.join("\n\n");
}
