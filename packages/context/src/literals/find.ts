/**
 * Which parts of a text have to stay as they are (plan 7.6, H6): code, quotes, URLs, paths, flags, names and numbers.
 * The rules stand in order, and a part belongs to the first rule that finds it. A part too many costs a few letters, and
 * a part too few may cost a path, so in doubt a rule takes it.
 */
export type LiteralKind =
  "mark" | "code" | "quote" | "url" | "path" | "flag" | "identifier" | "number" | "name";

export interface Found {
  readonly start: number;
  readonly end: number;
  readonly kind: LiteralKind;
}

interface Rule {
  readonly kind: LiteralKind;
  readonly pattern: RegExp;
  /** The end of a sentence does not belong to what stands before it. */
  readonly trims?: true;
}

const WORD = String.raw`[\p{L}\p{M}\p{N}_]`;
/** The space inside "1 500 000", which may also be one that does not break. */
const THIN = String.raw`[ \u00a0\u2009\u202f]`;
const KEYWORDS =
  "fn|def|func|function|class|const|let|var|struct|enum|impl|interface|type|async|public|static";

/**
 * Each pattern begins only where a word begins, or stops after a fixed number of letters. So a long text costs time in line
 * with its length, whatever somebody wrote into it.
 */
const RULES: readonly Rule[] = [
  { kind: "mark", pattern: /@@[Ll][Ii][Tt]_[A-Za-z0-9]{1,64}_[0-9]{1,9}@@/g },
  // A block that is never closed goes to the end of the text, as every renderer reads it.
  {
    kind: "code",
    pattern: /^[ \t]{0,8}(`{3,}|~{3,})[^\n]*(?:\n(?![ \t]*\1)[^\n]*)*(?:\n[ \t]*\1[`~]*)?/gm,
  },
  { kind: "code", pattern: /``[^\n]{1,2000}?``|`[^`\n]{1,2000}`/g },
  {
    kind: "quote",
    pattern: /«[^«»]{1,2000}»|“[^“”]{1,2000}”|„[^„“”]{1,2000}[“”]|"[^"\n]{1,2000}"/g,
  },
  {
    kind: "quote",
    pattern: /(?<![\p{L}\p{M}\p{N}])['‘][^'‘’\n]{1,300}['’](?![\p{L}\p{M}\p{N}])/gu,
  },
  { kind: "url", pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>«»"“”]+/gi, trims: true },
  // The row of a table is one thing. Its cells mean nothing alone.
  { kind: "code", pattern: /\|[^|\n]{1,300}(?:\|[^|\n]{1,300}){0,40}\|/g },
  // From the root, the home folder, a variable or a drive. A name with a space goes on when a slash follows it.
  {
    kind: "path",
    pattern:
      /(?<![\p{L}\p{N}/\\])(?:~|\.{1,2}|\$\{?\w{1,64}\}?|[A-Z]:)?[/\\][^\s/\\:*?"<>|«»]+(?:[/\\][^\s/\\:*?"<>|«»]+)*[/\\]?(?: [^\s/\\]{1,60}(?:\/[^\s/\\]{1,120})+)*/gu,
    trims: true,
  },
  {
    kind: "path",
    pattern: words("(?:W|[.@-])+(?:/(?:W|[.@+-])+)+/?", ".@/-"),
    trims: true,
  },
  // A file: the last part is an ending with a letter in it.
  {
    kind: "path",
    pattern: words("(?:W|-)+(?:\\.(?:W|-)+)*\\.(?=[0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}(?!W)", ".-"),
  },
  { kind: "flag", pattern: /(?<![^\s([{,;])--?[A-Za-z][\w-]*(?:=[^\s,;)]+)?/g },
  // A declaration keeps its keyword, and a call keeps its arguments.
  {
    kind: "identifier",
    pattern: words(
      `(?:(?:${KEYWORDS}) )?(?:[$@]?W+(?:::|\\.|->|#))*[$@]?W+\\([^()\\n]{0,300}\\)`,
      ".:>#$@",
    ),
  },
  // Any word with a sign in it that sentences do not have: snake_case, a::b, $HOME, x@example.com, ^[a-z]+$.
  {
    kind: "identifier",
    pattern:
      /(?<![^\s«»"“”(),;])(?=[^\s«»"“”(),;]*(?:[_$^{}[\]<>=\\*#@&+~]|::))[^\s«»"“”(),;]+(?:[,(][^\s«»"“”;]*[_$^{}[\]<>=\\*#@&+~])*/g,
    trims: true,
  },
  // Numbers with their sign, groups, parts, unit and currency: -17, 1 500 000, 12,50 €, 2026-03-31, 10:30.
  {
    kind: "number",
    pattern: words(
      `(?:[-+−](?=[0-9.]))?(?:[€$£]${THIN}?)?[0-9]+(?:${THIN}[0-9]{3}(?![0-9]))*(?:[.,:/-][0-9]+)*(?:${THIN}?[%‰€$£°])?(?!W)`,
    ),
  },
  // A word with letters and digits: v3.1, 4f2a9c1, H264. And a word with a capital inside: getUserById, API.
  { kind: "identifier", pattern: words("(?=W*[0-9])(?=W*\\p{L})W+(?:[.-][0-9]+)*") },
  { kind: "identifier", pattern: words("\\p{L}W*\\p{Lu}W*") },
];

/** A pattern that begins where a word begins. `W` stands for a letter of a word, and `also` for signs inside of one. */
function words(source: string, also = ""): RegExp {
  const inside = also.replace(/[-\]\\]/g, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_${inside}])${source.replace(/(?<!\\)W/g, WORD)}`,
    "gu",
  );
}

/** A capital that does not begin a sentence begins a name. */
const CAPITALISED = words("\\p{Lu}W+");
const SENTENCE_END = /[.!?;:·…\n*\-–—>]/;

const ENDS = ".,;:!?·…'’»”";
const PAIRS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
const OPENERS = Object.entries(PAIRS);

/** Every part to keep, in the order of the text. No two overlap. */
export function findLiterals(text: string): Found[] {
  let found: Found[] = [];
  for (const rule of RULES) found = withRule(text, found, rule);
  return withRule(text, found, { kind: "name", pattern: CAPITALISED });
}

/** Adds what a rule finds in the parts that no rule before it has taken. */
function withRule(text: string, found: Found[], rule: Rule): Found[] {
  const mine: Found[] = [];
  let next = 0;
  for (const match of text.matchAll(rule.pattern)) {
    const start = match.index;
    let end = start + match[0].length;
    if (rule.trims) end = trimmed(text, start, end);
    if (end <= start) continue;
    while (next < found.length && (found[next] as Found).end <= start) next += 1;
    const other = found[next];
    // A quote may hold what a rule before it took, for example an inline code. Then the quote takes it over.
    if (other !== undefined && other.start < end && !swallows(found, next, start, end)) continue;
    if (rule.kind === "name" && beginsSentence(text, start)) continue;
    mine.push({ start, end, kind: rule.kind });
  }
  if (mine.length === 0) return found;
  const kept = found.filter((old) => !within(mine, old));
  return kept.concat(mine).sort((a, b) => a.start - b.start);
}

/** The new part holds every old one that it touches, and it is larger. */
function swallows(found: readonly Found[], from: number, start: number, end: number): boolean {
  for (let at = from; at < found.length; at += 1) {
    const old = found[at] as Found;
    if (old.start >= end) return true;
    if (old.start < start || old.end > end) return false;
    if (old.start === start && old.end === end) return false;
  }
  return true;
}

/** `mine` is in order and has no overlaps, so the last one that begins before `old` decides. */
function within(mine: readonly Found[], old: Found): boolean {
  let [low, high] = [0, mine.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((mine[middle] as Found).start <= old.start) low = middle + 1;
    else high = middle;
  }
  const holder = mine[low - 1];
  return holder !== undefined && holder.end >= old.end;
}

/** Without the signs that end a sentence, and without a bracket that was opened before the part. */
function trimmed(text: string, start: number, end: number): number {
  const extra: Record<string, number> = {};
  for (let at = start; at < end; at += 1) {
    const sign = text[at] as string;
    if (sign in PAIRS) extra[sign] = (extra[sign] ?? 0) + 1;
    for (const [closer, opener] of OPENERS)
      if (sign === opener) extra[closer] = (extra[closer] ?? 0) - 1;
  }
  let last = end;
  for (; last > start; last -= 1) {
    const sign = text[last - 1] as string;
    if (sign in PAIRS) {
      if ((extra[sign] ?? 0) <= 0) break;
      extra[sign] = (extra[sign] ?? 0) - 1;
    } else if (!ENDS.includes(sign)) break;
  }
  return last;
}

function beginsSentence(text: string, start: number): boolean {
  let at = start - 1;
  while (at >= 0 && (text[at] === " " || text[at] === "\t")) at -= 1;
  return at < 0 || SENTENCE_END.test(text[at] as string);
}
