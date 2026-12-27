/**
 * Cuts a long answer into parts that a channel accepts (plan H15). A cut comes between words. A letter is never cut from its accent, and
 * an emoji never from its joiners. A code block that fits into a part stays whole. A longer one is cut between its lines: the fence is
 * closed at the end of the part and opened again in the next one with the same language, so that each part is shown as code.
 */
import { GatewayError } from "./errors.ts";
import type { ChannelTraits } from "./types.ts";

const GRAPHEMES = new Intl.Segmenter("el", { granularity: "grapheme" });
const lettersOf = (text: string): string[] =>
  [...GRAPHEMES.segment(text)].map((item) => item.segment);

type Measure = (text: string) => number;
const MEASURES: Readonly<Record<ChannelTraits["counts"], Measure>> = {
  graphemes: (text) => lettersOf(text).length,
  characters: (text) => [...text].length,
  utf16: (text) => text.length,
  bytes: (text) => Buffer.byteLength(text, "utf8"),
};

/** The length of a text as the channel counts it. */
export const lengthOf = (text: string, counts: ChannelTraits["counts"]): number =>
  MEASURES[counts](text);

interface CodeBlock {
  /** The line that opened it, with its language, and without its line break. */
  readonly open: string;
  readonly close: string;
  readonly lines: readonly string[];
  readonly whole: string;
}
type Piece = { readonly word: string } | { readonly block: CodeBlock };

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
/** A word with the spaces after it. A bracket of up to 60 signs, such as the mark `[token removed]` of a secret, stays in its word. */
const WORD = /(?:[^\s[]*\[[^[\]\n]{1,60}\]|\S*)\s*/gu;

/** Whether a line opens a code block, so that nothing may stand before it on its line. */
export const opensCode = (text: string): boolean => FENCE.test(text.split("\n", 1)[0] ?? "");

function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let code: { open: string; mark: string; lines: string[]; whole: string } | null = null;
  const end = (): void => {
    if (code === null) return;
    const { open, mark, lines, whole } = code;
    pieces.push({ block: { open, close: mark, lines, whole } });
    code = null;
  };
  for (const line of text.split(/(?<=\n)/)) {
    const bare = line.replace(/\r?\n$/, "");
    const fence = FENCE.exec(bare);
    if (code !== null) {
      code.whole += line;
      const mark = fence?.[1] ?? "";
      const closes = mark[0] === code.mark[0] && mark.length >= code.mark.length;
      if (closes && (fence?.[2] ?? "").trim() === "") end();
      else code.lines.push(line);
      continue;
    }
    if (fence !== null) {
      code = { open: bare, mark: fence[1] ?? "```", lines: [], whole: line };
      continue;
    }
    for (const word of line.match(WORD) ?? []) if (word !== "") pieces.push({ word });
  }
  // An answer that was cut off ends inside its code block. It is code all the same.
  end();
  return pieces;
}

/** Pieces of at most `most`. What a person sees as one letter is only cut when it alone is longer than that. */
function slicesOf(text: string, most: number, measure: Measure): string[] {
  const slices: string[] = [];
  let current = "";
  for (const letter of lettersOf(text)) {
    for (const unit of measure(letter) > most ? [...letter] : [letter]) {
      if (measure(unit) > most)
        throw new GatewayError("ERR_SPLIT_LIMIT", "one letter alone is longer than a part may be");
      if (current !== "" && measure(current + unit) > most) {
        slices.push(current);
        current = "";
      }
      current += unit;
    }
  }
  if (current !== "") slices.push(current);
  return slices;
}

const withBreak = (line: string): string => (line.endsWith("\n") ? line : `${line}\n`);

/** Parts of a code block, each one a block of its own. Undefined when the fence alone leaves no room for code. */
function blocksOf(block: CodeBlock, most: number, measure: Measure): string[] | undefined {
  const { close } = block;
  const closing = `${close}\n`;
  // A language with a long name is left out before the code gets no room.
  const fences = [`${block.open}\n`, `${close}\n`];
  const opening = fences.find((fence) => measure(fence + closing) * 2 <= most);
  if (opening === undefined) return undefined;
  const room = most - measure(opening + closing);
  const parts: string[] = [];
  let body = "";
  const flush = (): void => {
    if (body.trim() !== "") parts.push(opening + withBreak(body) + closing);
    body = "";
  };
  for (const line of block.lines) {
    const pieces =
      measure(withBreak(line)) > room ? slicesOf(line, room - measure("\n"), measure) : [line];
    for (const piece of pieces) {
      if (body !== "" && measure(body + withBreak(piece)) > room) flush();
      body += piece;
    }
  }
  flush();
  return parts;
}

/**
 * Splits an answer. Each part has something to read and is at most `most` long. Only spaces at a cut and the fences that are repeated differ
 * from the answer.
 */
export function splitAnswer(
  text: string,
  most: number,
  counts: ChannelTraits["counts"] = "graphemes",
): string[] {
  if (!Number.isInteger(most) || most < 1)
    throw new GatewayError("ERR_SPLIT_LIMIT", "the limit is a whole number of letters, from 1");
  const measure = MEASURES[counts];
  const parts: string[] = [];
  let current = "";
  let size = 0;
  const flush = (): void => {
    if (current.trim() !== "") parts.push(current);
    current = "";
    size = 0;
  };
  const add = (piece: string): void => {
    let length = measure(piece);
    // The space after the last word of a part may stand outside of it.
    if (size + length > most && size + measure(piece.trimEnd()) <= most) {
      current += piece.trimEnd();
      flush();
      return;
    }
    if (size + length > most) flush();
    if (length > most) {
      for (const slice of slicesOf(piece, most, measure)) {
        flush();
        current = slice;
      }
      length = measure(current);
      size = length;
      return;
    }
    current += piece;
    size += length;
  };
  for (const piece of piecesOf(text)) {
    if ("word" in piece) {
      add(piece.word);
      continue;
    }
    const { block } = piece;
    if (measure(block.whole) <= most) {
      add(block.whole);
      continue;
    }
    const blocks = blocksOf(block, most, measure);
    flush();
    if (blocks === undefined) for (const word of block.whole.match(/\S*\s*/gu) ?? []) add(word);
    else for (const part of blocks) parts.push(part);
  }
  flush();
  return parts;
}
