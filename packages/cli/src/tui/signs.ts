/** Signs that a terminal obeys or that nobody sees, for texts of which the person has to see everything. */

// Controls, direction marks, letters without a width, and variants of a letter that can carry hidden words.
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u17b4\u17b5\u3164\uffa0]|\u034f|[\ufe00-\ufe0e]|[\u{e0100}-\u{e01ef}]/gu;
const FIRST_PICTURE = 0x2400;
const DELETE = 0x7f;

/** Every such sign becomes one that can be seen. The end of a line is shown and still ends it. */
export function asSigns(text: string): string {
  return text.toWellFormed().replace(HIDDEN, (sign) => {
    const code = sign.codePointAt(0) ?? 0;
    if (sign === "\n") return "␊\n";
    if (code < 0x20) return String.fromCodePoint(FIRST_PICTURE + code);
    if (code === DELETE) return "␡";
    return `‹U+${code.toString(16).toUpperCase().padStart(4, "0")}›`;
  });
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the signs that are looked for
const COLOR_OR_CONTROL = /(\u001b\[[0-9;]*m)|\r\n|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Text with its colors and line ends, and with nothing else that a terminal would obey. */
export const onlyColors = (text: string): string =>
  text
    .replace(COLOR_OR_CONTROL, (sign, color: string | undefined) =>
      color === undefined ? (sign === "\r\n" ? "\n" : "") : color,
    )
    .replaceAll("\t", "  ");
