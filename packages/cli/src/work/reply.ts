/**
 * A message that is about one answer of before. Its words come first, so every list still begins with them, and behind them stands which answer is
 * meant: its number in the conversation, where that is known, and its beginning. The page and the terminal write it in the same way, and the page
 * loads this file, so it needs nothing of a program.
 */
import { oneLine } from "@harness/tools/text";

/** Enough to know an answer again. */
const MOST_LETTERS = 160;
/** Behind it can stand the marks of the pictures that the page has sent along. */
const MARK =
  /\n\n\[About (?:answer \d{1,5} of this conversation|your earlier words): “[^”\n]*”\](?=(?: \[picture [^\]\n]*\])*$)/u;

/** The beginning of an answer in one line, and with no sign in it that would end the mark. */
export const beginningOf = (answer: string): string =>
  oneLine(answer.replaceAll(/[“”]/g, '"'), MOST_LETTERS);

/** `nth` counts the answers from the first one on. Null: it is not known where the words were written. */
export const aboutAnswer = (words: string, answer: string, nth: number | null): string =>
  `${withoutMark(words)}\n\n[About ${
    nth === null ? "your earlier words" : `answer ${nth} of this conversation`
  }: “${beginningOf(answer)}”]`;

/**
 * What the person has written themselves. The beginning of the answer is from the model: a file, a picture or a server that is named in it was not
 * named by the person, so it brings nothing along, and it does not say what the person wants or in which language.
 */
export const withoutMark = (message: string): string => message.replace(MARK, "");
