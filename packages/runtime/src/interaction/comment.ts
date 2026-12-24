/**
 * A comment on a line becomes an instruction (plan 7.6 "Comments"). The model gets the file, the lines and the words that stand
 * there, so it does not have to guess what the person points at, also after the lines have moved.
 */
import { RuntimeError } from "../errors.ts";

export interface LineComment {
  /** What the person looked at. */
  readonly on: "plan" | "diff" | "preview";
  /** The file, relative to the project. A plan that is no file has a name, for example `plan`. */
  readonly file: string;
  /** Counted from 1. For a diff it is the line of the file on `side`. */
  readonly line: number;
  readonly endLine?: number;
  /** For a diff: the file before or after the change. */
  readonly side?: "old" | "new";
  /** The lines as they are shown, word for word. */
  readonly quote: string;
  readonly text: string;
}

const MAX_QUOTE_LINES = 40;

export function instructionOf(comments: readonly LineComment[]): string {
  if (comments.length === 0) throw new RuntimeError("ERR_COMMENT_INVALID", "there is no comment");
  const parts = comments.map((comment, at) => {
    const lead = comments.length === 1 ? "" : `${at + 1}. `;
    return `${lead}${placeOf(comment)}\n${quoted(comment.quote)}\nThe user says: ${comment.text.trim()}`;
  });
  const one =
    "The user commented on a line. Do what the comment asks at this place, and nothing beyond it.";
  const many = `The user commented on ${comments.length} places. Do what each comment asks at its place, and nothing beyond it.`;
  const moved =
    "The quoted text is what the user saw. If the file is different now, look for it before you change anything.";
  return [comments.length === 1 ? one : many, moved, ...parts].join("\n\n");
}

function placeOf({ on, file, line, endLine, side, text }: LineComment): string {
  const last = endLine ?? line;
  const isPlace = [line, last].every((at) => Number.isSafeInteger(at) && at >= 1) && last >= line;
  if (!isPlace || file === "" || /[\n\r\0]/.test(file) || text.trim() === "") {
    throw new RuntimeError("ERR_COMMENT_INVALID", "a comment has a file, a line and words");
  }
  const lines = last === line ? `line ${line}` : `lines ${line} to ${last}`;
  const which = on === "diff" ? `, ${side === "old" ? "before" : "after"} the change` : "";
  return `${JSON.stringify(file)}, ${lines} of the ${on}${which}:`;
}

/** Every line gets a mark, so nothing in the quote can look like the words of the user. */
function quoted(quote: string): string {
  const lines = quote.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
  const shown = lines.slice(0, MAX_QUOTE_LINES).map((line) => `> ${line}`);
  const more = lines.length - shown.length;
  return [...shown, ...(more > 0 ? [`(and ${more} more lines)`] : [])].join("\n");
}
