/** Colors and widths of one terminal. State is always a word or a sign too, never a color alone. */
import type { Writable } from "node:stream";
import { oneLine } from "@harness/tools/text";
import type { Io } from "../io.ts";

type Paint = (text: string) => string;

export interface Look {
  /** Columns. Output that is no terminal has 80. */
  readonly width: number;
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

export function lookOf(io: Io, isPlain: boolean): Look {
  const out: Writable & { isTTY?: boolean; columns?: number } = io.stdout;
  const width = Math.max(20, out.columns ?? 80);
  const { NO_COLOR, TERM } = io.env;
  const hasColors = out.isTTY === true && !isPlain && !NO_COLOR && TERM !== "dumb";
  if (!hasColors) {
    return { width, strong: asIs, quiet: asIs, good: asIs, bad: asIs, warn: asIs, amber: asIs };
  }
  return {
    width,
    strong: painted("1", "22"),
    quiet: painted("2", "22"),
    good: painted("32", "39"),
    bad: painted("31", "39"),
    warn: painted("33", "39"),
    amber: painted("38;5;214", "39"),
  };
}

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Signs that take two columns. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303e\uff01-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|\ufe0f/u;

/** The columns of a text without colors. A Greek letter with accents has one, also when the accents are signs of their own. */
export function cells(text: string): number {
  let sum = 0;
  for (const { segment } of letters.segment(text)) sum += WIDE.test(segment) ? 2 : 1;
  return sum;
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
