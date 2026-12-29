/** Says when lines that an edit wanted to add took the place of some that were there. */
import { withoutKeys } from "../run/private-key.ts";
import { byForm } from "../run/redact.ts";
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
  const gone = lost.filter(
    (line) => !kept.has(line.trim()) && !HOLDS_A_PLACE.test(line) && !isChangedIn(added, line),
  );
  if (gone.length === 0) return null;
  // A credential is known by its whole form. In one line of it, or in the beginning of a line, nobody would see it any more.
  const open = new Set(linesOf(byForm(withoutKeys(before))));
  const shown = gone.map((line) =>
    open.has(line)
      ? `\`${firstBytes(Buffer.from(line, "utf8"), LINE_BYTES)}\``
      : "a line with a credential that is not shown",
  );
  return `gone from the file: ${shown.join(", ")}. If it should stay, put it back`;
}

/** Whoever writes a function puts it in the place of these. Two of the words stand in pieces, because here they mark no work that is left. */
const HOLDS_A_PLACE =
  /^\s*(?:pass|\.\.\.|(?:#|\/\/)\s*TO(?:DO)\b.*|raise NotImplementedError\b.*|throw new Error\(.*not impl(?:emented).*)$/iu;

/** `return round(x)` that is `return round(x, 2)` now: all its words stand in one of the new lines, in their order. */
function isChangedIn(added: readonly string[], line: string): boolean {
  const words = line.match(WORDS);
  if (words === null) return false;
  return added.some((one) => {
    let found = 0;
    for (const word of one.match(WORDS) ?? []) if (word === words[found]) found += 1;
    return found === words.length;
  });
}
const WORDS = /[\p{L}\p{N}_]+/gu;

const wordsIn = (lines: readonly string[]): string[] => lines.filter((line) => line.trim() !== "");
