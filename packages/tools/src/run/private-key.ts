/**
 * Finds private keys in a text by their first and last line (Appendix B, "Redaction"), and by the form of their lines where neither of the two
 * is there, as after a command that prints only the middle of a file. The ends say more, so the whole text is asked before lines are chosen.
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

/** `git diff --color` and others write such orders around a line. */
const COLOR = String.raw`(?:\u001b\[[0-9;]*[mK])*`;
/** What `cat -n`, `grep -n` and `grep` in several files write before a line: its number, its file, or both. */
const PLACE = String.raw`(?:[ \t]*\d+[ \t]*[:|\t-][ \t]?|[^\s:]{1,120}(?::\d+:|-\d+-)[ \t]*|[^\s:]{1,120}:(?=[A-Za-z0-9+/]))`;
/** Of the width that every line of a key has but the last: 64 letters in PEM and PGP, 70 in OpenSSH. */
const LETTERS = "(?:[A-Za-z0-9+/]{70}|[A-Za-z0-9+/]{64})(?![A-Za-z0-9+/])";
/** One line of this width, with the signs around it. `cat -e` ends it with `$` or `^M$`. */
const WIDE = new RegExp(
  `^${COLOR}${PLACE}?${COLOR}${String.raw`[\s"'\x60#>|*+\-,;(/…]*?`}(${LETTERS})${String.raw`(?:\\[nr]|\^M|[\s"'\x60+,;)\\…$])*`}${COLOR}$`,
);
/** The end of a line as a text in quotes has it, also in a text inside of another one. */
const WRITTEN_END = String.raw`(?:\\{1,4}r)?\\{1,4}n`;
/** The lines of a key in one line, as in a value of JSON. The last one is shorter. */
const JOINED = new RegExp(
  `(?:${WRITTEN_END}${LETTERS}){2,}(?:${WRITTEN_END}[A-Za-z0-9+/]+={0,2})?`,
  "g",
);
/**
 * How the bytes of a private key begin, in letters: RSA, a curve or Ed25519 in both of their forms, OpenSSH, and a whole file with such a first
 * line that somebody has written in letters once more, as Kubernetes does. A certificate and a public key begin in another way.
 */
const STARTS = new RegExp(
  `(?:${[
    "MII[A-Za-z0-9+/]{2}[AQgw]IBA(?:AK[BC]|DANBgkqhkiG9w0BAQEF)",
    "MII[A-Za-z0-9+/]{5}BgkqhkiG9w0BBQ0",
    "MI[GH][A-Za-z0-9+/]AgE(?:AMB[A-Z]GByqGSM49|BBD|BBE)",
    "MHcCAQEE",
    "M(?:C4CAQA|FECAQE)wBQYDK2V",
    "b3BlbnNzaC1rZXktdjEA",
    "LS0tLS1CRUdJTiB(?:QUklWQVRF|SU0EgUFJJVkFUR|FQyBQUklWQVRF|EU0EgUFJJVkFUR|PUEVOU1NIIFBSSVZBVE|FTkNSWVBURUQgUFJJVkFUR|QR1AgUFJJVkFUR)",
  ].join("|")})[A-Za-z0-9+/]*={0,2}(?:${WRITTEN_END}[A-Za-z0-9+/]+={0,2})*`,
  "g",
);
/** A shorter one is a word about such a beginning. */
const SHORTEST_KEY = 40;
const MOST_AROUND = 200;
const CUT_BEFORE = /^…[A-Za-z0-9+/]+$/;
const CUT_AFTER = /^[A-Za-z0-9+/]+…$/;
/** One line can be a digest. A key of 8192 bits has about a hundred lines, and what is longer is a picture, a font or a signature. */
const [FEWEST_LINES, MOST_LINES] = [2, 130];
/** So many different letters two lines of chance have. A list of digests has 16. */
const FEWEST_LETTERS = 30;
/** The first and the last line of everything that has the same form: certificates, public keys, signatures. */
const ENDS = /-----(BEGIN|END) ((?:[A-Z0-9]+ )*[A-Z0-9]+)-----/g;

interface Span {
  readonly from: number;
  readonly to: number;
}

/** The same text, and in each line that belongs to a private key the words that stand for it. */
export const withoutKeys = (text: string): string => partWithoutKeys(text, 0, text.length);

/** A part of a text in the same form. The ends of a key are looked for in the whole of it. */
export function partWithoutKeys(text: string, begin: number, end: number): string {
  let clean = "";
  let at = begin;
  for (const { from, to } of keysIn(text)) {
    if (to <= at) continue;
    if (from >= end) break;
    clean += text.slice(at, Math.max(at, from));
    clean += text.slice(Math.max(at, from), Math.min(to, end)).replace(/[^\r\n]+/g, KEY_REMOVED);
    at = Math.min(to, end);
  }
  return clean + text.slice(at, end);
}

function keysIn(text: string): Span[] {
  const found = [...withEnds(text), ...byTheirStart(text)];
  const known = [...found, ...blocksIn(text)];
  const middles = [...withoutEnds(text, known), ...inOneLine(text, known)];
  return [...found, ...middles].sort((one, other) => one.from - other.from);
}

/** Keys whose first bytes say what they are, in one line or in lines of any width. */
function byTheirStart(text: string): Span[] {
  return [...text.matchAll(STARTS)].flatMap(({ 0: whole, index: from }) => {
    if (whole.length < SHORTEST_KEY) return [];
    const to = from + whole.length;
    const isWholeLine = /^\r?(?:\n|$)/.test(text.slice(to, to + 2));
    // Behind a value that stands in one line another one begins, and behind a line of a key the next line of it.
    const isWrapped = isWholeLine && whole.length <= MOST_AROUND && !whole.includes("\\");
    return [{ from, to: isWrapped ? endOfOpen(text, to, text.length) : to }];
  });
}

/** Two lines of a key or more in one line of the text, with `\n` between them. */
function inOneLine(text: string, known: readonly Span[]): Span[] {
  return [...text.matchAll(JOINED)].flatMap(({ 0: whole, index }) => {
    const to = index + whole.length;
    const pieces = whole.match(/[A-Za-z0-9+/]{64,}/g) ?? [];
    if (pieces.length > MOST_LINES || !isChance(pieces.join(""))) return [];
    let from = index;
    while (index - from < MOST_AROUND && /[A-Za-z0-9+/]/.test(text[from - 1] ?? "")) from -= 1;
    return known.some((one) => one.from <= from && to <= one.to) ? [] : [{ from, to }];
  });
}

/**
 * Every block with a name that is no private key, and from the beginning or to the end of the text when one of its lines is not there. What
 * stands between the ends of a private key is looked at like any other text.
 */
function blocksIn(text: string): Span[] {
  const found: Span[] = [];
  /** Before the first end nobody knows whether a block is open. */
  let from: number | null | undefined;
  for (const { 1: which, 2: what = "", index } of text.matchAll(ENDS)) {
    const isKeyOfSomebody = /PRIVATE KEY(?: BLOCK)?$/.test(what);
    if (which === "END" && from !== null && !isKeyOfSomebody)
      found.push({ from: from ?? 0, to: index });
    from = which === "END" || isKeyOfSomebody ? null : index;
  }
  if (typeof from === "number") found.push({ from, to: text.length });
  return found;
}

/** Lines of one width, one behind the other, that look like chance and stand in no block that says what it is. */
function withoutEnds(text: string, known: readonly Span[]): Span[] {
  const found: Span[] = [];
  let run = { from: 0, to: 0, before: 0, width: 0, lines: 0, letters: "" };
  const close = () => {
    const { from, to, before, lines, letters } = run;
    run = { from: 0, to: 0, before: 0, width: 0, lines: 0, letters: "" };
    if (lines === 0 || lines > MOST_LINES || !isChance(letters)) return;
    if (known.some((one) => one.from <= from && to <= one.to)) return;
    const stop = text.indexOf("\n", to + 1);
    const end = stop < 0 ? text.length : stop;
    const first = text.slice(before, Math.max(before, from - 1));
    const last = text.slice(to + 1, end);
    // Whoever has cut a passage out of the text says so, and one whole line with a cut one beside it is no digest any more.
    const isMarked = [CUT_BEFORE.test(first), CUT_AFTER.test(last)];
    if (lines + isMarked.filter(Boolean).length < FEWEST_LINES) return;
    const isCut = isMarked[0] || (before === 0 && isPiece(first));
    found.push({ from: isCut ? before : from, to: isMarked[1] || isPiece(last) ? end : to });
  };
  for (let at = 0; at <= text.length; ) {
    const stop = text.indexOf("\n", at);
    const to = stop < 0 ? text.length : stop;
    const letters = to - at > MOST_AROUND ? undefined : WIDE.exec(text.slice(at, to))?.[1];
    if (letters === undefined || letters.length !== run.width) close();
    if (letters !== undefined) {
      if (run.lines === 0)
        run = {
          ...run,
          from: at,
          before: text.lastIndexOf("\n", at - 2) + 1,
          width: letters.length,
        };
      run.to = to;
      run.lines += 1;
      run.letters += letters;
    }
    at = to + 1;
  }
  close();
  return found;
}

const isChance = (letters: string): boolean =>
  new Set(letters).size >= FEWEST_LETTERS &&
  [/[a-z]/, /[A-Z]/, /\d/].every((form) => form.test(letters));

/** The rest of a line of a key beside whole ones: its last one, or one that the window has cut. A word in capitals and small letters is none. */
function isPiece(line: string): boolean {
  const letters = bare(line);
  return (
    LAST.test(letters) && (letters.endsWith("=") || (LINE.test(letters) && /[\d+/]/.test(letters)))
  );
}

function withEnds(text: string): Span[] {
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
