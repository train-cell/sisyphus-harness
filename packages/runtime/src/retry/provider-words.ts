/** What a provider says about a refusal, in its own words. They are the words of a stranger: whoever shows them takes the signs of control out. */
const MOST_LETTERS = 400;
/** A server in between answers with a page for a browser, and its first letters are no reason. */
const PAGE = /<(?:!doctype|html|head|body)\b/i;
/** What the vendor client writes when an answer had no body. */
const NO_BODY = /^status code \(no body\)$/;

/** A text of JSON up to its end, or up to where the body was cut. Half a sign at the cut is left out. */
const CUT_MESSAGE =
  /"(?:message|detail)"\s*:\s*"((?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)/u;

type Fields = { readonly [name: string]: unknown };

const fieldsOf = (value: unknown): Fields | null =>
  typeof value === "object" && value !== null ? (value as Fields) : null;

/** `errorText` is what the vendor client made of the answer: the number, the name of the server, and the body. Null: nothing to quote. */
export function wordsOfProvider(errorText: string): string | null {
  const words = (messageIn(errorText.slice(errorText.indexOf("{"))) ?? errorText)
    .replace(/^endpoint:\S+ API error \(\d+\): /, "")
    .replace(/^\d{3}:? /, "")
    .replace(/\s+/g, " ")
    .trim()
    // The body can end in the middle of a sign, and the record takes no half of one.
    .toWellFormed();
  if (words === "" || PAGE.test(words) || NO_BODY.test(words)) return null;
  const letters = [...words];
  return letters.length <= MOST_LETTERS ? words : `${letters.slice(0, MOST_LETTERS - 1).join("")}…`;
}

function messageIn(json: string): string | null {
  try {
    const body = fieldsOf(JSON.parse(json));
    const error = fieldsOf(body?.error) ?? body;
    const told = [error?.message, body?.error, body?.detail].find((one) => typeof one === "string");
    return typeof told === "string" ? told : null;
  } catch {
    // The vendor client cuts a long body, and then its end is missing. What it says stands before that.
    const [, begun] = CUT_MESSAGE.exec(json) ?? [];
    return begun === undefined ? null : (JSON.parse(`"${begun}"`) as string);
  }
}
