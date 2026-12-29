/**
 * The marks of a model's answer, in the form that WhatsApp shows (plan §13, function 1). A model writes Markdown: two stars for bold, a hash for a
 * heading, a link with its address behind it. The phone shows these signs as they are, and knows one star for bold and one tilde for a line
 * through the words. Code is never changed, and no word is.
 */

/** What is code: a block between two fences, one that has no end, or a piece in a line. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/u;
const HEADING = /^[ \t]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gmu;
/** Two lines below are no mark here, though Markdown has them for bold too: an answer about code has names like `__init__`. */
const BOLD = /\*\*(?=\S)([^\n]*?\S)\*\*/gu;
const STRUCK = /~~(?=\S)([^\n]*?\S)~~/gu;
const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gu;

/** The text as the phone shows it. */
export function forPhone(text: string): string {
  return text
    .split(CODE)
    .map((part, at) => (at % 2 === 1 ? part : marked(part)))
    .join("");
}

function marked(text: string): string {
  return (
    text
      // A heading is one bold line, so what is bold inside of it needs no mark of its own.
      .replace(HEADING, (_, words: string) => `*${words.replace(BOLD, "$1")}*`)
      .replace(BOLD, "*$1*")
      .replace(STRUCK, "~$1~")
      .replace(LINK, (_, words: string, address: string) =>
        words === address ? address : `${words} (${address})`,
      )
  );
}
