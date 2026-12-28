/**
 * Finds private keys in a whole text by their first and last line (Appendix B, "Redaction"). Whoever is shown only some lines of a file sees
 * neither of the two, so this has to be asked before the lines are chosen.
 */

/** What stands in the place of a key, once for each of its lines, so that the other lines keep their numbers. */
export const KEY_REMOVED = "[private key removed]";
const BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
const END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
/** A line of a key without the signs around it. A shorter word can be anything, so only the last line of a key is one. */
const LINE = /^[A-Za-z0-9+/=]{16,}$/;
const LAST = /^[A-Za-z0-9+/=]+$/;
/** So many letters in one piece are a key wherever they stand, also when its lines are joined in the source of a program. */
const PIECE = /[A-Za-z0-9+/=]{40,}/;
/** The signs around a line of a key in a comment, a text of YAML, a changed file or the source of a program. */
const BEFORE = /^(?:[\s"'`#>|*+\-,;(]|\/\/)*/;
const AFTER = new Set(" \t\r\"'`+,;)\\");
/** `Proc-Type: 4,ENCRYPTED` and others that can stand between the first line and the key. */
const HEAD = /^[A-Za-z][A-Za-z0-9-]*: /;

interface Span {
  readonly from: number;
  readonly to: number;
}

/** The same text, and in each line that belongs to a private key the words that stand for it. */
export function withoutKeys(text: string): string {
  let clean = "";
  let at = 0;
  for (const { from, to } of keysIn(text)) {
    clean += text.slice(at, from);
    clean += text.slice(from, to).replace(/[^\r\n]+/g, KEY_REMOVED);
    at = to;
  }
  return clean + text.slice(at);
}

function keysIn(text: string): Span[] {
  const begins = spansOf(text, BEGIN);
  const ends = spansOf(text, END);
  const found: Span[] = [];
  let next = 0;
  /** The last lines of keys whose first line is not here, up to this place. */
  const endsBefore = (until: number) => {
    for (let end = ends[next]; end !== undefined && end.from < until; end = ends[next]) {
      const from = beginOfTail(text, end.from, found.at(-1)?.to ?? 0);
      if (from < end.from) found.push({ from, to: end.to });
      next += 1;
    }
  };
  begins.forEach(({ from, to: inside }, index) => {
    endsBefore(from);
    const other = begins[index + 1]?.from ?? text.length;
    const end = ends[next];
    if (end !== undefined && end.from < other) {
      next += 1;
      // Code that speaks of both lines has no key between them.
      if (isKey(text.slice(inside, end.from))) found.push({ from, to: end.to });
      return;
    }
    const to = endOfOpen(text, inside, other);
    if (to > inside) found.push({ from, to });
  });
  endsBefore(Number.POSITIVE_INFINITY);
  return found;
}

const spansOf = (text: string, form: RegExp): Span[] =>
  [...text.matchAll(form)].map(({ 0: whole, index }) => ({
    from: index,
    to: index + whole.length,
  }));

const isKey = (between: string): boolean =>
  PIECE.test(between) || between.split("\n").some((line) => LINE.test(bare(line)));

/** Where a key without a last line ends: after the last line that can belong to one. */
function endOfOpen(text: string, from: number, until: number): number {
  let end = from;
  let at = text.indexOf("\n", from) + 1;
  let isBegun = false;
  while (at > 0 && at < until) {
    const stop = text.indexOf("\n", at);
    const to = stop < 0 ? until : Math.min(stop, until);
    const line = bare(text.slice(at, to));
    if (LINE.test(line)) {
      isBegun = true;
      end = to;
    } else if (isBegun) {
      return LAST.test(line) ? to : end;
    } else if (line !== "" && !HEAD.test(line)) return end;
    at = stop < 0 ? 0 : stop + 1;
  }
  return end;
}

/** Where the lines of a key begin that stand directly before its last line, when only this end of the key is here. */
function beginOfTail(text: string, end: number, after: number): number {
  let begin = end;
  // The line of the end can hold the last letters too.
  let at = text.lastIndexOf("\n", end - 1) + 1;
  if (at >= after && LINE.test(bare(text.slice(at, end)))) begin = at;
  let isFirst = true;
  while (at > after) {
    const from = text.lastIndexOf("\n", at - 2) + 1;
    const line = bare(text.slice(from, at - 1));
    if (from < after || !(LINE.test(line) || (isFirst && LAST.test(line)))) break;
    if (LINE.test(line)) begin = from;
    isFirst = false;
    at = from;
  }
  return begin;
}

/** The line without the signs around it. From the end by hand: an expression would begin anew at each sign of a long line. */
function bare(line: string): string {
  let end = line.length;
  for (;;) {
    if (AFTER.has(line[end - 1] ?? "")) end -= 1;
    else if (line[end - 2] === "\\" && "nr".includes(line[end - 1] ?? "?")) end -= 2;
    else break;
  }
  return line.slice(0, end).replace(BEFORE, "");
}
