/**
 * Our own lines as a screen reader should read them (plan §14, H13): a word in the place of a sign, a comma in the place of a point between two
 * things, and no lines that are only drawn. What has to be read letter by letter, such as a command that a person allows, stays as it is.
 */

/** Signs with which a line begins, and what they say. */
const WORDS: Readonly<Record<string, string>> = {
  ...{ "✓": "done: ", "✗": "failed: ", "!": "note: ", "?": "not known: " },
  ...{ "→": "next: ", "±": "changed: ", "❯": "you: ", "⋯": "left out: " },
  // These only draw something, or say that a line begins.
  ...{ "·": "", "•": "", "▸": "", "▾": "", "●": "", "…": "" },
};
const BEGINS = /^(\s*)([✓✗!?→±❯⋯·•▸▾●…]) /u;
/** Lines, bars and boxes. */
const DRAWN = / ?[\u2500-\u259f]+ ?/gu;

// Two signs that no text can bring along: `visible` takes them out of what others have written, and `exact` out of the rest.
const [OPEN, CLOSE] = ["\ue010", "\ue011"];
const MARKS = /[\ue010\ue011]/gu;
const KEPT = /\ue010([^\ue011]*)\ue011/gu;

/** A text that `spoken` leaves as it is. Only for a look that speaks, because `spoken` takes the marks away again. */
export const exact = (text: string): string => `${OPEN}${text.replace(MARKS, "")}${CLOSE}`;

export function spoken(text: string): string {
  const kept: string[] = [];
  const held = text.replace(KEPT, (_all, one: string) => `${OPEN}${kept.push(one) - 1}${CLOSE}`);
  const lines = held.split("\n").map((line) =>
    line
      .replace(BEGINS, (_all, before: string, sign: string) => `${before}${WORDS[sign] ?? ""}`)
      .replaceAll(" · ", ", ")
      .replaceAll(" → ", " to ")
      .replace(DRAWN, " ")
      .trimEnd(),
  );
  return lines
    .join("\n")
    .replace(/\ue010(\d+)\ue011/gu, (_all, at: string) => kept[Number(at)] ?? "");
}
