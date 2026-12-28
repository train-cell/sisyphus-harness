/** Says when lines that an edit wanted to add took the place of some that were there. */
import { firstBytes } from "../text.ts";
import { linesOf } from "./text-file.ts";

/** So few lines may have been meant as the place of the new ones. Whoever replaces more of them wants to. */
const MOST_LOST = 3;
/** So many more lines come than go. */
const FEWEST_ADDED = 3;
const LINE_BYTES = 160;

/** The note for the model, or null when nothing speaks for a mistake. A repair of some lines is no news to whoever wrote it. */
export function goneNote(before: string, after: string): string | null {
  const [old, now] = [linesOf(before), linesOf(after)];
  const most = Math.min(old.length, now.length);
  let start = 0;
  while (start < most && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < most - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  const lost = wordsIn(old.slice(start, old.length - end));
  const added = wordsIn(now.slice(start, now.length - end));
  if (lost.length === 0 || lost.length > MOST_LOST) return null;
  if (added.length < lost.length + FEWEST_ADDED) return null;
  const kept = new Set(added.map((line) => line.trim()));
  const gone = lost.filter((line) => !kept.has(line.trim()));
  if (gone.length === 0) return null;
  const shown = gone.map((line) => `\`${firstBytes(Buffer.from(line, "utf8"), LINE_BYTES)}\``);
  return `gone from the file: ${shown.join(", ")}. If it should stay, put it back`;
}

const wordsIn = (lines: readonly string[]): string[] => lines.filter((line) => line.trim() !== "");
