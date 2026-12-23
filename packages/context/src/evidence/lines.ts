/**
 * The lines of a long output that say what happened (plan H4 step 5, H6 "Pack changed lines, symbols, failing assertions and
 * source references first"). A line is shown whole and with its number, or it is cut at a mark, and every gap says how many
 * lines it leaves out. This is the general choice for any output. Filters that know a format come with M2.5.
 */

/** What a line is worth. The first pattern that fits counts. */
const WORTH: readonly (readonly [number, RegExp])[] = [
  // The check that failed, and what it expected.
  [
    100,
    /\b(?:assert(?:ion)?(?:error)?|expected|received|actual|left|right)\b\s*[:=!(]|panicked at|✗|✘|×|^\s*E\s{2,}/i,
  ],
  [
    90,
    /\b(?:FAIL(?:ED|URE)?|ERROR|FATAL|error(?:\[\w+\])?:|Traceback|ERR!|ERR_[A-Z_]+|E\d{3,4}|TS\d{4})|(?:Error|Exception)\b|^\s*(?:fatal|panic|error|Uncaught|Unhandled|not ok)\b/,
  ],
  [
    80,
    /σφ[άα]λμα|απ[έε]τυχ|αποτυχ[ίι]α|εξα[ίι]ρεση|αδ[ύυ]νατ|δεν (?:βρ[έε]θηκ|υπ[άα]ρχ|επιτρ[έε]πετ|μπ[όο]ρ)/i,
  ],
  [
    80,
    /\b(?:no such file|not found|cannot|can't|could not|unable to|(?:permission|access) denied|segmentation fault|core dumped|undefined reference|timed out|out of memory)\b/i,
  ],
  // A place in a file: a.py:12, a.ts(3,4), File "a.py", line 3.
  [70, /\w\.\w{1,6}(?::\d+|\(\d+)|\bline \d+/],
  [60, /^(?:diff --git|@@ |--- |\+\+\+ )/],
  [50, /^[+-](?![+-])/],
  [40, /\b(?:warn(?:ing)?|passed|failed|exit(?:ed)?(?: code| with)?|total|tests?:?)\b/i],
];
/** The beginning says what ran, and the end says how it went. */
const FIRST = 3;
const LAST = 5;
/** Lines beside a worthy one, which explain it. */
const BESIDE = 1;
const LONGEST_LINE = 400;

export interface Shown {
  readonly text: string;
  readonly shownLines: number;
  readonly totalLines: number;
}

function worth(line: string): number {
  // A pattern looks at the beginning only, so a line of a megabyte costs no more than another.
  const head = line.slice(0, LONGEST_LINE);
  return WORTH.find(([, pattern]) => pattern.test(head))?.[0] ?? 0;
}

/** The most useful lines within a number of bytes, in their order. A short output comes back as it is. */
export function relevantLines(output: string, maxBytes: number): Shown {
  const lines = output.split("\n");
  if (Buffer.byteLength(output) <= maxBytes) {
    return { text: output, shownLines: lines.length, totalLines: lines.length };
  }
  const worths = lines.map((line, at) =>
    at < FIRST || at >= lines.length - LAST ? Math.max(95, worth(line)) : worth(line),
  );
  // A line beside a worthy one comes right after it.
  const beside = worths.map((_, at) => {
    const near = worths.slice(Math.max(0, at - BESIDE), at + BESIDE + 1);
    return Math.max(...near) - 1;
  });
  const order = lines
    .map((_, at) => at)
    .filter((at) => Math.max(worths[at] as number, beside[at] as number) >= 40)
    // Of equal lines the first ones come first: later errors often follow from them.
    .sort(
      (a, b) =>
        Math.max(worths[b] as number, beside[b] as number) -
          Math.max(worths[a] as number, beside[a] as number) || a - b,
    );
  const taken = new Set<number>();
  // The gap at the end has no line of its own.
  let room = maxBytes - GAP_BYTES;
  for (const at of order) {
    // The number, the line end, and at worst a gap beside the line.
    const cost = Buffer.byteLength(shownLine(lines[at] as string, at)) + 1 + GAP_BYTES;
    if (cost > room) continue;
    room -= cost;
    taken.add(at);
  }
  const shown: string[] = [];
  let next = 0;
  for (const at of [...taken].sort((a, b) => a - b)) {
    if (at > next) shown.push(gap(at - next));
    shown.push(shownLine(lines[at] as string, at));
    next = at + 1;
  }
  if (next < lines.length) shown.push(gap(lines.length - next));
  return { text: shown.join("\n"), shownLines: taken.size, totalLines: lines.length };
}

const gap = (count: number) => `[${count} ${count === 1 ? "line" : "lines"} left out]`;
const GAP_BYTES = 34;

function shownLine(line: string, at: number): string {
  if (line.length <= LONGEST_LINE) return `${at + 1}: ${line}`;
  const cut = line.slice(0, LONGEST_LINE).toWellFormed();
  return `${at + 1}: ${cut} [${line.length - LONGEST_LINE} more letters]`;
}
