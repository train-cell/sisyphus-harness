/** Signs that a terminal obeys or that nobody sees, for texts of which the person has to see everything. */
import { writtenInText } from "@harness/tools/text";
import { pictured } from "../show/signs.ts";

/** For names and texts: every such sign but the ones that pictures and some languages need. */
export const asSigns = (text: string): string => writtenInText(text, pictured);

/** No language writes more accents on one letter. A terminal draws them over the lines around it. */
const ACCENTS = /(\p{M}{6})\p{M}+/gu;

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
