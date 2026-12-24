/** Text from a screen, and how two names are compared. Greek and English follow the same rules. */

/** Small letters without accents, with one sigma, and one space between the words. */
export function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A pattern for `plain` text. Its words are whole words, also for Greek letters, which `\b` does not know. */
export const words = (...alternatives: string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "u");

/**
 * Puts `to` in the place of a value, wherever it stands by itself. Capitals, accents and the two small sigmas make no
 * difference, because a title often writes a name in another way. What is in braces is the name of an input and stays.
 */
export function replaced(text: string, value: string, to: string): string {
  const wanted = folded(value.normalize("NFC").trim()).join("");
  if (wanted === "") return text;
  const letters = [...text.normalize("NFC")];
  const forms = folded(letters.join(""));
  // The place of each letter in the folded text, where a letter can have two units.
  const places = new Map<number, number>();
  let length = 0;
  for (const [index, form] of forms.entries()) {
    places.set(length, index);
    length += form.length;
  }
  places.set(length, letters.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}]|\\{[^{}]*)${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|[^{}]*\\})`,
    "gu",
  );
  let from = 0;
  let made = "";
  for (const found of forms.join("").matchAll(pattern)) {
    const [begin, end] = [found.index, found.index + wanted.length].map((at) => places.get(at));
    if (begin === undefined || end === undefined) continue;
    made += letters.slice(from, begin).join("") + to;
    from = end;
  }
  return made + letters.slice(from).join("");
}

/** Each letter in its plain form. One that has no form of one letter stays, so that every letter keeps its place. */
const folded = (text: string): string[] =>
  [...text].map((letter) => {
    const form = plain(letter);
    return [...form].length === 1 ? form : letter;
  });

const LONGEST = 160;
/** Letters that nobody sees: signs for the direction of a text, places that are not in use, and forms of a letter before. */
const UNSEEN = /\p{C}|[\u{E0100}-\u{E01EF}]/gu;

/**
 * A name from a screen as one short line. Braces are the signs for an input of a skill and quotes end a name, so a title
 * cannot bring them along. Neither can it bring letters that the person does not see and an AI reads.
 */
export function label(text: string, longest = LONGEST): string {
  const line = text
    .toWellFormed()
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(UNSEEN, "")
    .replace(/<!--/g, "< !--")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/[“”«»`"]/g, "'")
    .replace(/\s+/gu, " ")
    .trim();
  const letters = [...line];
  return letters.length <= longest ? line : `${letters.slice(0, longest - 1).join("")}…`;
}
