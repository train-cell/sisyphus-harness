/** Colors and widths of one terminal. State is always a word or a sign too, never a color alone. */
import type { Writable } from "node:stream";
import { oneLine } from "@harness/tools/text";
import { type Language, languageOf } from "../history/language.ts";
import type { Io } from "../io.ts";
import { colorsOf, DARK, type Palette, paintsOf } from "./palette.ts";

type Paint = (text: string) => string;

export interface Look {
  /** Columns. Output that is no terminal has 80. */
  readonly width: number;
  /** The words of the person: Greek or English (`languageOf`). Absent: English. */
  readonly language?: Language;
  /** The lines go to a screen reader (`spoken.ts`). */
  readonly speaks?: boolean;
  readonly strong: Paint;
  readonly quiet: Paint;
  readonly good: Paint;
  readonly bad: Paint;
  readonly warn: Paint;
  /** The color of the product. */
  readonly amber: Paint;
}

const asIs: Paint = (text) => text;
const painted =
  (on: string, off: string): Paint =>
  (text) =>
    `\u001b[${on}m${text}\u001b[${off}m`;

/** Without a color, for a file and for output that is no terminal. */
export const plainLook = (width: number, language: Language): Look => ({
  ...{ width, language },
  ...{ strong: asIs, quiet: asIs, good: asIs, bad: asIs, warn: asIs, amber: asIs },
});

const SPOKEN_WIDTH = 100_000;

/** `palette` is the theme that the person has chosen: null has no colors, and the standard one leaves these lines the colors of the terminal. */
export function lookOf(
  io: Io,
  isPlain: boolean,
  {
    speaks = false,
    palette = DARK,
  }: { speaks?: boolean; palette?: Palette | null | undefined } = {},
): Look {
  const out: Writable & { isTTY?: boolean; columns?: number } = io.stdout;
  const width = Math.max(20, out.columns ?? 80);
  const { NO_COLOR, TERM } = io.env;
  const hasColors = out.isTTY === true && !isPlain && !NO_COLOR && TERM !== "dumb";
  // Whoever listens hears whole sentences, and the terminal breaks the lines.
  if (speaks) return { ...plainLook(SPOKEN_WIDTH, languageOf(io.env)), speaks };
  if (!hasColors || palette === null) return plainLook(width, languageOf(io.env));
  const colors = colorsOf(io);
  if (palette !== DARK && colors !== "none")
    return { width, language: languageOf(io.env), ...paintsOf(palette, colors) };
  return {
    width,
    language: languageOf(io.env),
    strong: painted("1", "22"),
    quiet: painted("2", "22"),
    good: painted("32", "39"),
    bad: painted("31", "39"),
    warn: painted("33", "39"),
    amber: painted("38;5;214", "39"),
  };
}

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Signs that take two columns: the wide ones of East Asia as Unicode lists them, and pictures. */
const WIDE =
  /[\u1100-\u115f\u2329\u232a\u2630-\u2637\u268a-\u268f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{1b2ff}\u{1d300}-\u{1d37f}\u{1f1e6}-\u{1f1ff}\u{1f200}-\u{1f2ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u;
/** Signs that take a column of their own also inside of a letter: vowels of India and of Thailand, for example. */
const BESIDE =
  /[\p{Mc}\p{L}\u065f\u0f7f\u102b\u102c\u1031\u1033-\u1035\u1038\u103a-\u103e\uff00-\uffef]/u;
/** The second and third part of a Korean letter: they stand in the place of the first. */
const INSIDE = /[\u1160-\u11ff\ud7b0-\ud7ff]/u;
const NARROW = /^[ -~\u00a0-\u02ff\u0370-\u0482\u048a-\u052f]*$/;

/**
 * The columns of a text without colors. A Greek letter with accents has one, also when the accents are signs of their own. In doubt it is
 * one more: a line that is longer than this says is cut by the terminal, and nobody would see that something is missing.
 */
export function cells(text: string): number {
  if (NARROW.test(text)) return text.length;
  let sum = 0;
  for (const { segment } of letters.segment(text)) {
    sum += WIDE.test(segment) ? 2 : 1;
    for (const sign of [...segment].slice(1))
      if (BESIDE.test(sign) && !INSIDE.test(sign)) sum += WIDE.test(sign) ? 2 : 1;
  }
  return sum;
}

/** The letters of a text, for lines of this width. One that is wider than a whole line, which nobody writes, comes in its parts. */
export function* lettersOf(text: string, width: number): Iterable<string> {
  for (const { segment } of letters.segment(text)) {
    if (cells(segment) > width) yield* segment;
    else yield segment;
  }
}

/** One line of at most so many columns. */
export function fit(text: string, width: number): string {
  const line = oneLine(text, 10_000);
  if (cells(line) <= width) return line;
  let kept = "";
  let used = 1;
  for (const { segment } of letters.segment(line)) {
    used += cells(segment);
    if (used > width) break;
    kept += segment;
  }
  return `${kept.trimEnd()}…`;
}

const padded = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - cells(text)));

/** Rows below each other. The last column gets the rest of the line and is cut there. */
export function table(rows: readonly (readonly string[])[], width: number): string {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const widths = Array.from({ length: Math.max(0, columns - 1) }, (_, index) =>
    Math.max(...rows.map((row) => cells(row[index] ?? ""))),
  );
  const before = widths.reduce((sum, one) => sum + one + 2, 0);
  const longest = Math.max(0, ...rows.map((row) => cells(row[columns - 1] ?? "")));
  // On a narrow terminal the last column goes below the others instead of losing its words.
  const isNarrow = width - before < Math.min(24, longest);
  return rows
    .map((row) => {
      const first = row
        .slice(0, columns - 1)
        .map((cell, index) => padded(cell, widths[index] ?? 0));
      const last = row[columns - 1] ?? "";
      if (isNarrow) return `${fit(first.join("  ").trimEnd(), width)}\n    ${fit(last, width - 4)}`;
      return `${first.join("  ")}  ${fit(last, width - before)}`.trimEnd();
    })
    .join("\n");
}

type Fact = readonly [name: string, text: string];

/**
 * Names, and beside each what is said about it. Here nothing is cut: a text goes on below its first line, and on a narrow terminal it stands
 * below its name.
 */
export function facts(
  rows: readonly Fact[],
  width: number,
  named = (name: string): string => name,
): string {
  const widest = Math.max(0, ...rows.map(([name]) => cells(name))) + 2;
  const longest = Math.max(0, ...rows.map(([, text]) => cells(text)));
  const isNarrow = width - widest < Math.min(24, longest);
  const lines = rows.map(([name, text]) => {
    if (isNarrow) return `${named(hung(name, width))}\n${wrapped(text, width, "    ")}`;
    const [first = "", ...more] = wrapped(text, width - widest).split("\n");
    const beside = `${named(padded(name, widest))}${first}`;
    return [beside, ...more.map((line) => " ".repeat(widest) + line)].join("\n");
  });
  return lines.join("\n");
}

/** Words in lines of at most so many columns, each with the same beginning. */
export function wrapped(text: string, width: number, before = ""): string {
  const room = Math.max(10, width - cells(before));
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line === "" ? word : `${line} ${word}`;
      if (cells(next) > room && line !== "") {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines.map((line) => `${before}${line}`.trimEnd()).join("\n");
}

/** What a person has to read to its end: the lines after the first one begin below its words. */
export const hung = (text: string, width: number, before = "  "): string =>
  wrapped(oneLine(text, 10_000), width - before.length).replaceAll("\n", `\n${before}`);

/** For example `3 min 20 s`. */
export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The time at this computer. */
export function localTime(utc: string): string {
  const at = new Date(utc);
  if (Number.isNaN(at.getTime())) return utc;
  const two = (value: number): string => String(value).padStart(2, "0");
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `${day} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

export const count = (value: number, one: string, many = `${one}s`): string =>
  `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;
