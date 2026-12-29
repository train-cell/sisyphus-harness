/** The changed lines of a file for a terminal. A question in `run` shows them too, so nothing here loads the interface (plan §7.8). */
import type { DiffLine } from "../tui/changes.ts";
import { cells, type Look, lettersOf } from "./look.ts";
import { asSigns } from "./signs.ts";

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
export function piecesOf(text: string, width: number): string[] {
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
