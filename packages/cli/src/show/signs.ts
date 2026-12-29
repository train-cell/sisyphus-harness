/** How the terminal writes a sign that it would obey, or that nobody would see. */
import { written, writtenInText } from "@harness/tools/text";

const FIRST_PICTURE = 0x2400;
const DELETE = 0x7f;

const named = (sign: string): string =>
  `‹U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}›`;

/** The end of a line is shown and still ends it. Other orders to a terminal have pictures of their own. */
export function pictured(sign: string): string {
  const code = sign.codePointAt(0) ?? 0;
  if (sign === "\n") return "␊\n";
  if (code < 0x20) return String.fromCodePoint(FIRST_PICTURE + code);
  return code === DELETE ? "␡" : named(sign);
}

/** For names and texts: every such sign but the ones that pictures and some languages need. */
export const asSigns = (text: string): string => writtenInText(text, pictured);

/** For a question about an action: every such sign, whatever it is good for in a text. */
export const everySign = (text: string): string => written(text, pictured);

/** The same for a text of several lines that is shown as it is, for example a program. */
export const everySignInLines = (text: string): string =>
  written(text, (sign) => (sign === "\n" || sign === "\t" ? sign : pictured(sign)));

/** For a text that somebody reads or takes with them: only the signs that no text needs. Pictures of several signs stay whole. */
export const oddSignInLines = (text: string): string =>
  writtenInText(text, (sign) => (sign === "\n" || sign === "\t" ? sign : pictured(sign)));

/** For what stands in one line above a question: the end of a line is shown and ends nothing, so nobody writes a line of their own there. */
export const everySignInALine = (text: string): string =>
  written(text, (sign) => (sign === "\n" ? "␊" : pictured(sign)));
