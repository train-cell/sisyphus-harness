/**
 * The places of the words that were searched, in a passage that was found (plan H13 "History"): a word is found without its accents and
 * in any case, and the text is kept as it was said. Touches neither `window` nor the DOM: it is tested without a browser.
 */

export interface Piece {
  readonly text: string;
  readonly found: boolean;
}

/** A character without its accents and in lower case, as the search compares them. */
const fold = (character: string): string =>
  character.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The text cut into pieces, one of them for each run of characters that is a place of a word, and the rest between them. */
export function markedOf(text: string, query: string): Piece[] {
  const characters = [...text];
  const folded = characters.map(fold);
  // Which character each letter of the folded text belongs to, so that a place in it can be given back as characters.
  const owner: number[] = [];
  folded.forEach((part, index) => {
    for (let unit = 0; unit < part.length; unit++) owner.push(index);
  });
  const joined = folded.join("");
  const found = characters.map(() => false);
  for (const word of query
    .split(/\s+/)
    .map(fold)
    .filter((part) => part !== "")) {
    for (let at = joined.indexOf(word); at !== -1; at = joined.indexOf(word, at + 1)) {
      for (let index = owner[at] ?? 0; index <= (owner[at + word.length - 1] ?? 0); index++)
        found[index] = true;
    }
  }
  const pieces: Piece[] = [];
  characters.forEach((character, index) => {
    const marked = found[index] === true;
    const last = pieces.at(-1);
    if (last !== undefined && last.found === marked)
      pieces[pieces.length - 1] = { text: last.text + character, found: marked };
    else pieces.push({ text: character, found: marked });
  });
  return pieces;
}
