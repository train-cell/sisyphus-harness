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
