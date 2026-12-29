/** The parts of a conversation as lines. Each state is a sign or a word, and a color only helps to find it (plan H15). */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { broken } from "../art/card.ts";
import { cells, count, duration, fit, type Look, lettersOf } from "../show/look.ts";
import { UNDONE, usageText } from "../show/receipt.ts";
import { isUndone } from "../undone.ts";
import type { DiffLine, FileChange } from "./changes.ts";
import type { Drawing } from "./picture/drawing.ts";
import type { Details } from "./settings.ts";
import { asSigns } from "./signs.ts";
import type { Theme } from "./theme.ts";
import type { Block, Tone } from "./view.ts";

type Of<K extends Block["kind"]> = Extract<Block, { kind: K }>;
export function blockLines(
  block: Block,
  theme: Theme,
  isOpen: (path: string) => boolean,
  details: Details = "less",
): string[] {
  switch (block.kind) {
    case "person": {
      const lines = personLines(block, theme);
      const drawn = drawnLines(block.pictures, theme);
      return details === "more" && block.at !== undefined
        ? [theme.quiet(hourOf(block.at)), ...lines, ...drawn]
        : [...lines, ...drawn];
    }
    case "call":
      return [...callLines(block, theme, details), ...drawnLines(block.pictures, theme)];
    case "note":
      return noteLines(block.text, block.tone, theme);
    case "check":
      return hanging(`${signOf(block.outcome, theme)} `, `${block.name}: ${block.detail}`, theme);
    case "changes":
      return changesLines(block.files, theme, isOpen, block.root, block.pictures);
    case "receipt":
      return receiptLines(block, theme);
    case "output":
      return outputLines(block, theme);
    case "text":
    case "page":
      return block.text.split("\n").flatMap((line) => broken(asSigns(line), theme.width));
  }
}

const drawnLines = (pictures: readonly Drawing[] | undefined, theme: Theme): string[] =>
  (pictures ?? []).flatMap((one) => one.lines(theme.width));

/** The first line begins with the sign, and the others below its words. */
function hanging(
  sign: string,
  text: string,
  theme: Theme,
  paint: (line: string) => string = (line) => line,
): string[] {
  const room = theme.width - 2;
  return text
    .split("\n")
    .flatMap((line) => broken(line, room))
    .map((line, at) => `${at === 0 ? sign : "  "}${paint(line)}`.trimEnd());
}

function personLines({ how, text }: Of<"person">, theme: Theme): string[] {
  const words = how === "goal" ? text : `${text} (while it worked)`;
  return hanging(theme.amber("❯ "), oneByOne(words), theme, theme.strong);
}

/** What a person has pasted may have signs that a terminal obeys. */
const oneByOne = (text: string): string =>
  text.replaceAll("\t", "  ").split("\n").map(asSigns).join("\n");

const NOTE_SIGNS: Readonly<Record<Tone, string>> = { quiet: "·", good: "✓", bad: "✗", warn: "!" };

export function noteLines(text: string, tone: Tone, theme: Theme): string[] {
  return hanging(theme[tone](`${NOTE_SIGNS[tone]} `), oneByOne(text), theme, theme[tone]);
}

/** What a command prints stands as it is, below the line that says how it ended. */
function outputLines({ text, cut, head, tone }: Of<"output">, theme: Theme): string[] {
  const lines = text.replace(/\n$/, "").split("\n");
  const printed =
    text === "" ? [] : lines.flatMap((line) => piecesOf(ownLine(line), theme.width - 2));
  return [
    ...(head === null
      ? [`${theme.amber("…")} ${theme.quiet("it works")}`]
      : noteLines(head, tone, theme)),
    ...(cut === 0 ? [] : [theme.quiet(`  ⋯ ${cutText(cut)}`)]),
    ...printed.map((line) => `  ${line}`.trimEnd()),
  ];
}
export const cutText = (cut: number): string =>
  `${cut.toLocaleString("en")} letters before this are in the record only`;
/** A tab is a space here, not a hidden sign: tables of many programs are full of them. */
export const ownLine = (line: string): string => asSigns(line.replaceAll("\t", "  "));

const signOf = (outcome: string, theme: Theme): string => {
  if (outcome === "passed") return theme.good("✓");
  return outcome === "failed" ? theme.bad("✗") : theme.warn("?");
};

/** The hour and the minute of a moment, as this computer has them. */
export function hourOf(at: number): string {
  const when = new Date(at);
  return `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
}

function callLines(
  { summary, isInside, state, code, ms }: Of<"call">,
  theme: Theme,
  details: Details,
): string[] {
  const full = details === "more";
  const sign = {
    running: theme.amber("…"),
    done: theme.good("✓"),
    failed: theme.bad("✗"),
    unknown: theme.warn("?"),
  }[state];
  const end =
    state === "unknown"
      ? " · not known how it ended"
      : state === "failed"
        ? ` · ${code}`
        : ms === null || (ms < 1_000 && !full)
          ? ""
          : ` · ${duration(ms)}`;
  const before = isInside ? "  " : "";
  const [first = "", ...more] = summary.split("\n");
  // With `/details more` every line of the summary is shown, and no line is cut off with "…".
  const words = full ? [first, ...more].join(" · ") : more.length === 0 ? first : `${first} …`;
  const paint = { running: theme.quiet, done: theme.quiet, failed: theme.bad, unknown: theme.warn }[
    state
  ];
  const all = theme.width - before.length - 2;
  // On a narrow terminal the end goes below the words, because it says what became of them.
  if (cells(end) > all / 2)
    return [
      `${before}${sign} ${fit(asSigns(words), all)}`,
      `${before}  ${paint(fit(end.slice(3), all))}`,
    ];
  return [`${before}${sign} ${fit(asSigns(words), all - cells(end))}${paint(end)}`];
}

/** The same words as `receiptText`, and here a long line goes on below itself. */
function receiptLines({ receipt, near = [] }: Of<"receipt">, theme: Theme): string[] {
  const { terminal_state, state_reason: reason, checks, approvals } = receipt;
  const isLeft = isUndone({ state: terminal_state, state_reason: reason });
  const isGood = terminal_state === "succeeded" && !isLeft;
  const why = reason === undefined ? "" : `: ${reason.replaceAll("_", " ")}`;
  const time = Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc);
  const used = approvals.length === 0 ? "" : ` · ${count(approvals.length, "approval")} used`;
  const tone = isLeft ? theme.warn : isGood ? theme.good : theme.bad;
  const below = { ...theme, width: theme.width - 2 };
  const more = [
    ...checks.flatMap((one) =>
      hanging(`${signOf(one.outcome, theme)} `, `${one.check_id}: ${oneByOne(one.detail)}`, below),
    ),
    ...receipt.outstanding_effects.flatMap(({ kind, target }) =>
      hanging(theme.warn("! "), `not known: ${kind} ${asSigns(target)}`, below, theme.warn),
    ),
    ...broken(`${duration(time)} · ${usageText(receipt.usage)}${used}`, below.width).map(
      theme.quiet,
    ),
    ...near.flatMap((line) => hanging(theme.warn("! "), line, below, theme.warn)),
  ];
  return [
    ...hanging(
      tone(isLeft ? "? " : isGood ? "✓ " : "✗ "),
      isLeft ? UNDONE : `${terminal_state.replaceAll("_", " ")}${why}`,
      theme,
      tone,
    ),
    ...more.map((line) => `  ${line}`),
  ];
}

const lineCount = ({ added, removed }: { readonly added: number; readonly removed: number }) =>
  [...(added > 0 ? [`+${added}`] : []), ...(removed > 0 ? [`−${removed}`] : [])].join(" ");

export function changesLines(
  files: readonly FileChange[],
  theme: Theme,
  isOpen: (path: string) => boolean,
  root: string | null = null,
  pictures?: Of<"changes">["pictures"],
): string[] {
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const all = lineCount({ added, removed });
  const head = `${count(files.length, "file")}${all === "" ? "" : `, ${all}`}`;
  return [
    `${theme.amber("±")} ${theme.strong(head)}`,
    ...files.flatMap((file) => {
      const drawing = pictures?.get(file.path);
      const lines = fileLines(file, theme, isOpen(file.path), root);
      return drawing === undefined ? lines : [...lines, ...drawing.lines(theme.width)];
    }),
  ];
}

/** A text that a terminal shows as a link to a file: OSC 8, with the sign that ends it. */
export const fileLink = (folder: string, path: string, text: string): string =>
  `\u001b]8;;${pathToFileURL(join(folder, path)).href}\u0007${text}\u001b]8;;\u0007`;

function fileLines(file: FileChange, theme: Theme, isOpen: boolean, root: string | null): string[] {
  const { path, how, why, lines } = file;
  const end = [how, lineCount(file), ...(why === null ? [] : [`(${why})`])]
    .filter((word) => word !== "")
    .join(" ");
  const sign = lines.length === 0 ? "·" : isOpen ? "▾" : "▸";
  const name = asSigns(path);
  const head =
    cells(name) + cells(end) + 6 <= theme.width
      ? [`  ${sign} ${root === null ? name : fileLink(root, path, name)}  ${theme.quiet(end)}`]
      : [
          ...broken(name, theme.width - 4).map((line, at) => `  ${at === 0 ? sign : " "} ${line}`),
          ...broken(end, theme.width - 4).map((line) => `    ${theme.quiet(line)}`),
        ];
  return isOpen ? [...head, ...diffLines(lines, theme, 4)] : head;
}

/** Lines of a file with their numbers. A long one goes on below itself: a cut one could hide what matters. */
export function diffLines(lines: readonly DiffLine[], theme: Look, before: number): string[] {
  const numbers = lines.map(({ now, old }) => now ?? old ?? 0);
  const digits = String(Math.max(1, ...numbers)).length;
  const room = Math.max(6, theme.width - before - digits - 3);
  const margin = " ".repeat(before);
  return lines.flatMap(({ sign, text }, at) => {
    if (sign === "~") return [`${margin}${theme.quiet("⋯")}`];
    const paint = sign === "+" ? theme.good : sign === "-" ? theme.bad : (same: string) => same;
    // A tab is a space here, not a hidden sign: files of many languages are full of them.
    return piecesOf(asSigns(text.replaceAll("\t", "  ")), room).map((piece, part) => {
      const number = part === 0 ? String(numbers[at]).padStart(digits) : " ".repeat(digits);
      return `${margin}${theme.quiet(number)} ${paint(`${part === 0 ? sign : " "} ${piece}`)}`.trimEnd();
    });
  });
}

/** Cuts at the edge, not between words: in a file each space counts. */
function piecesOf(text: string, width: number): string[] {
  const pieces: string[] = [];
  let open = "";
  let used = 0;
  for (const segment of lettersOf(text, width)) {
    const size = cells(segment);
    if (used + size > width) {
      pieces.push(open);
      [open, used] = ["", 0];
    }
    open += segment;
    used += size;
  }
  return [...pieces, open];
}
