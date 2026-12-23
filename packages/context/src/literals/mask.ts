/**
 * Literals that nobody may change are taken out of a text before it is rewritten, and put back after it (plan H6). In
 * their place stands `@@LIT_<nonce>_N@@`. The nonce is new for each text and does not occur in it, so a mark that somebody
 * wrote into the text is a literal like any other. A mark that is lost, doubled or damaged is an error.
 */
import { randomBytes } from "node:crypto";
import { ContextError } from "../errors.ts";
import { findLiterals, type LiteralKind } from "./find.ts";

export interface Literal {
  readonly text: string;
  readonly kind: LiteralKind;
}

export interface Masked {
  /** The text with a mark in the place of each literal. */
  readonly text: string;
  readonly nonce: string;
  readonly literals: readonly Literal[];
}

export interface MaskOptions {
  /** Makes a nonce of letters and digits. Only a test gives its own. */
  readonly nonce?: () => string;
}

export function maskLiterals(text: string, options: MaskOptions = {}): Masked {
  const make = options.nonce ?? (() => randomBytes(6).toString("hex"));
  let nonce = make();
  while (text.toLowerCase().includes(nonce.toLowerCase())) nonce = make();
  const literals: Literal[] = [];
  let out = "";
  let from = 0;
  for (const { start, end, kind } of findLiterals(text)) {
    out += `${text.slice(from, start)}${markOf(nonce, literals.length)}`;
    literals.push({ text: text.slice(start, end), kind });
    from = end;
  }
  return { text: out + text.slice(from), nonce, literals };
}

export const markOf = (nonce: string, index: number): string => `@@LIT_${nonce}_${index}@@`;

export interface RestoreOptions {
  /**
   * `same`: the marks stand in the order of the text before, else "copy a to b" could become "copy b to a" without a word.
   * `free` is for a caller that knows that its rewrite may move them, for example into another language.
   */
  readonly order?: "same" | "free";
}

/** Puts every literal back. Each mark must stand in the text exactly once, and in the same order. */
export function restoreLiterals(
  text: string,
  masked: Masked,
  { order = "same" }: RestoreOptions = {},
): string {
  const { text: whole, times, seen } = putBack(text, masked);
  const lost = times.flatMap((count, index) => (count === 0 ? [index] : []));
  if (lost.length > 0) {
    throw new ContextError(
      "ERR_LITERAL_LOST",
      `${lost.length} of ${times.length} protected parts are missing, the first is mark ${lost[0]}`,
    );
  }
  const doubled = times.findIndex((count) => count > 1);
  if (doubled !== -1) {
    throw new ContextError(
      "ERR_LITERAL_DOUBLED",
      `the protected part ${doubled} stands there twice`,
    );
  }
  const moved = order === "same" ? seen.findIndex((index, at) => index !== at) : -1;
  if (moved !== -1) {
    throw new ContextError(
      "ERR_LITERAL_MOVED",
      `the protected part ${seen[moved]} stands in another place`,
    );
  }
  return whole;
}

/**
 * Puts back the literals of a text that is allowed to be shorter, such as a summary. A mark may be missing or stand there
 * twice, but one that never existed or that was changed is an error here too.
 */
export function restoreSome(text: string, masked: Masked): string {
  return putBack(text, masked).text;
}

/** What goes on with the word, the number or the path beside it. A mark beside a mark does so too. */
const BEFORE = /(?:[\p{L}\p{M}\p{N}_/\\@-]|\p{N}[.,])$/u;
const AFTER = /^(?:[\p{L}\p{M}\p{N}_/\\@-]|[.,]\p{N})/u;

/** Whether something is written onto the mark that stands from `start` to `end`. */
const touched = (text: string, start: number, end: number): readonly [boolean, boolean] => [
  BEFORE.test(text.slice(Math.max(0, start - 2), start)),
  AFTER.test(text.slice(end, end + 2)),
];

function putBack(
  text: string,
  masked: Masked,
): { text: string; times: number[]; seen: readonly number[] } {
  const { nonce, literals } = masked;
  const mark = new RegExp(`@@LIT_${nonce}_(0|[1-9][0-9]{0,8})@@`, "g");
  const atFirst = Array.from(masked.text.matchAll(mark), ({ 0: found, index }) =>
    touched(masked.text, index, index + found.length),
  );
  const seen: number[] = [];
  // Outside of the marks the nonce has no place. Where it stands, a mark was changed.
  if (text.replace(mark, " ").toLowerCase().includes(nonce.toLowerCase())) {
    throw new ContextError("ERR_LITERAL_DAMAGED", "the mark of a protected part was changed");
  }
  const times = literals.map(() => 0);
  const restored = text.replace(mark, (found, digits: string, at: number) => {
    const index = Number(digits);
    const literal = literals[index];
    if (literal === undefined) {
      throw new ContextError("ERR_LITERAL_UNKNOWN", `there is no protected part ${digits}`);
    }
    const [before, after] = touched(text, at, at + found.length);
    const [had, hadAfter] = atFirst[index] ?? [false, false];
    if ((before && !had) || (after && !hadAfter)) {
      throw new ContextError(
        "ERR_LITERAL_DAMAGED",
        `something was written onto the protected part ${digits}`,
      );
    }
    times[index] = (times[index] ?? 0) + 1;
    seen.push(index);
    return literal.text;
  });
  return { text: restored, times, seen };
}

/** Rewrites a text around its literals. */
export async function rewriteAround(
  text: string,
  rewrite: (masked: string) => string | Promise<string>,
  options: RestoreOptions = {},
): Promise<string> {
  const masked = maskLiterals(text);
  return restoreLiterals(await rewrite(masked.text), masked, options);
}
