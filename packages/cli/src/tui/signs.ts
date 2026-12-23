/** Signs that a terminal obeys or that nobody sees, for texts of which the person has to see everything. */

// Controls, direction marks, letters without a width, and variants of a letter that can carry hidden words.
const HIDDEN =
  /[\u2800\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u17b4\u17b5\u3164\uffa0]|\u034f|[\ufe00-\ufe0e]|[\u{e0100}-\u{e01ef}]/gu;
const FIRST_PICTURE = 0x2400;
const DELETE = 0x7f;

/** No language writes more accents on one letter. A terminal draws them over the lines around it. */
const ACCENTS = /(\p{M}{6})(\p{M}+)/gu;

const named = (sign: string): string =>
  `‹U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}›`;

/** Every such sign becomes one that can be seen. The end of a line is shown and still ends it. */
export function asSigns(text: string): string {
  return text
    .toWellFormed()
    .replace(HIDDEN, (sign) => {
      const code = sign.codePointAt(0) ?? 0;
      if (sign === "\n") return "␊\n";
      if (code < 0x20) return String.fromCodePoint(FIRST_PICTURE + code);
      return code === DELETE ? "␡" : named(sign);
    })
    .replace(ACCENTS, (_all, few: string, more: string) => few + [...more].map(named).join(""));
}

/** For texts in which such a letter means nothing: only the accents that a letter can have. */
export const fewAccents = (text: string): string => text.replace(ACCENTS, "$1");

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the signs that are looked for
const COLOR_OR_CONTROL = /(\u001b\[[0-9;]*m)|\r\n|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

// The ones that turn the direction of a text or that nobody sees. Joiners stay, because pictures are made with them.
const UNSEEN =
  /[\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/** Text with its colors and line ends, and with nothing else that a terminal would obey or that would hide something. */
export const onlyColors = (text: string): string =>
  fewAccents(text)
    .replace(UNSEEN, "")
    .replace(COLOR_OR_CONTROL, (sign, color: string | undefined) =>
      color === undefined ? (sign === "\r\n" ? "\n" : "") : color,
    )
    .replaceAll("\t", "  ");
