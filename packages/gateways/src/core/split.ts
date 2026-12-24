/**
 * Cuts a long answer into parts that a channel accepts (plan H15). A cut comes only between words, after a space or a line break.
 * A code block is one unit that is never cut. A letter is never cut from its accent, and an emoji never from its joiners, because
 * every cut is made between grapheme clusters.
 */
import { GatewayError } from "./errors.ts";

const GRAPHEMES = new Intl.Segmenter("el", { granularity: "grapheme" });

interface Atom {
  readonly text: string;
  readonly code: boolean;
}

const countOf = (text: string): number => [...GRAPHEMES.segment(text)].length;

/** Slices of at most `most` letters. Each slice ends on a grapheme boundary. */
function slicesOf(text: string, most: number): string[] {
  const letters = [...GRAPHEMES.segment(text)].map((item) => item.segment);
  const slices: string[] = [];
  for (let at = 0; at < letters.length; at += most)
    slices.push(letters.slice(at, at + most).join(""));
  return slices;
}

/** Lines of the answer, where a fence starts and ends a code block. A code block is one atom, even when it is not closed. */
function atomsOf(text: string): Atom[] {
  const atoms: Atom[] = [];
  let code: string[] | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const fence = /^\s*```/.test(line);
    if (code !== null) {
      code.push(line);
      if (fence) {
        atoms.push({ text: code.join(""), code: true });
        code = null;
      }
      continue;
    }
    if (fence) {
      code = [line];
      continue;
    }
    // Words end after their space. A space is never part of a grapheme cluster, so no cut splits one.
    for (const word of line.match(/\S*\s*/gu) ?? [])
      if (word !== "") atoms.push({ text: word, code: false });
  }
  if (code !== null) atoms.push({ text: code.join(""), code: true });
  return atoms;
}

/** Splits an answer. A limit is a whole number of letters from one up. */
export function splitAnswer(text: string, most: number): string[] {
  if (!Number.isInteger(most) || most < 1)
    throw new GatewayError("ERR_SPLIT_LIMIT", "the limit is a whole number of letters, from 1");
  const parts: string[] = [];
  let current = "";
  let size = 0;
  const flush = (): void => {
    if (current === "") return;
    // A part of spaces only is no part, so it joins the one before it.
    if (current.trim() === "" && parts.length > 0) parts[parts.length - 1] += current;
    else if (current.trim() !== "") parts.push(current);
    current = "";
    size = 0;
  };
  for (const atom of atomsOf(text)) {
    const n = countOf(atom.text);
    if (atom.code && n > most) {
      // A code block that is longer than a part is sent whole, in a part of its own, and never cut.
      flush();
      parts.push(atom.text);
      continue;
    }
    const pieces = n > most ? slicesOf(atom.text, most) : [atom.text];
    for (const piece of pieces) {
      const k = countOf(piece);
      if (size + k > most) flush();
      current += piece;
      size += k;
    }
  }
  flush();
  return parts;
}
