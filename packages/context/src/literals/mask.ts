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

/** Puts every literal back. Each mark must stand in the text exactly once. The order may be another one. */
export function restoreLiterals(text: string, masked: Masked): string {
  const { text: whole, times } = putBack(text, masked);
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
  return whole;
}

/**
 * Puts back the literals of a text that is allowed to be shorter, such as a summary. A mark may be missing or stand there
 * twice, but one that never existed or that was changed is an error here too.
 */
export function restoreSome(text: string, masked: Masked): string {
  return putBack(text, masked).text;
}

function putBack(text: string, masked: Masked): { text: string; times: number[] } {
  const { nonce, literals } = masked;
  const mark = new RegExp(`@@LIT_${nonce}_(0|[1-9][0-9]{0,8})@@`, "g");
  // Outside of the marks the nonce has no place. Where it stands, a mark was changed.
  if (text.replace(mark, " ").toLowerCase().includes(nonce.toLowerCase())) {
    throw new ContextError("ERR_LITERAL_DAMAGED", "the mark of a protected part was changed");
  }
  const times = literals.map(() => 0);
  const restored = text.replace(mark, (_mark, digits: string) => {
    const literal = literals[Number(digits)];
    if (literal === undefined) {
      throw new ContextError("ERR_LITERAL_UNKNOWN", `there is no protected part ${digits}`);
    }
    times[Number(digits)] = (times[Number(digits)] ?? 0) + 1;
    return literal.text;
  });
  return { text: restored, times };
}

/** Rewrites a text around its literals. */
export async function rewriteAround(
  text: string,
  rewrite: (masked: string) => string | Promise<string>,
): Promise<string> {
  const masked = maskLiterals(text);
  return restoreLiterals(await rewrite(masked.text), masked);
}
