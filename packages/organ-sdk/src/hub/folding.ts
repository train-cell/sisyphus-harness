/**
 * Letters that look alike, made the same: for a name that wants to be taken for another one, and for words that a search shall not find. The
 * result is only compared and never shown.
 */

/** Letters without a picture. The other signs that nobody sees are known by their kind. */
const FILLERS = /[\u115f\u1160\u2800\u3164\uffa0]/gu;

/** One case, no accents, one kind of space, no sign that nobody sees. The end of a line stays as a space. */
export function folded(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .normalize("NFKD")
    .replace(FILLERS, "")
    .replace(/[\p{Cf}\p{Mn}\p{Cc}]/gu, "")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .replaceAll("ß", "ss");
}

/** Greek and Cyrillic letters with the Latin one that they look like. Capitals first: Η looks like H, and η like n. */
const LATIN: ReadonlyMap<string, string> = pairs(
  ["ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", "ABEZHIKMNOPTYX"],
  ["αεηικνορτυχγω", "aenikvoptuxyw"],
  ["АВЕКМНОРСТУХІЈЅԌԚԜ", "ABEKMHOPCTYXIJSGQW"],
  ["авекмнорстухіјѕԁһԛԝґпгь", "abekmhopctyxijsdhqwrnrb"],
);
/** What a Latin or a Cyrillic letter looks like in a Greek word. */
const GREEK: ReadonlyMap<string, string> = pairs(
  ["ABEZHIKMNOPTYX", "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ"],
  ["abenikvoptuxywµ", "αβεηικνορτυχγωμ"],
);
const DIGITS: ReadonlyMap<string, string> = pairs(["0134578", "oieastb"]);

function pairs(...rows: readonly (readonly [string, string])[]): ReadonlyMap<string, string> {
  return new Map(
    rows.flatMap(([from, to]) => {
      const others = [...to];
      return [...from].map((sign, at): [string, string] => [sign, others[at] ?? sign]);
    }),
  );
}

const through = (text: string, letters: ReadonlyMap<string, string>): string =>
  text.replace(/[^\s!-/:-@]/gu, (sign) => letters.get(sign) ?? sign);

/** The text as a reader of Latin letters sees it. */
export const latin = (text: string): string => through(text.normalize("NFKD"), LATIN);

/**
 * Words with a Greek letter in them, all in Greek letters. Other words stay as they are. A word has an end here and below, because one of millions of
 * letters is more than a pattern can take in one piece.
 */
export const greek = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\p{L}\p{M}]{1,4096}/gu, (word) =>
      /\p{Script=Greek}/u.test(word) ? through(through(word, LATIN_OF_CYRILLIC), GREEK) : word,
    );

const LATIN_OF_CYRILLIC: ReadonlyMap<string, string> = new Map(
  [...LATIN].filter(([sign]) => /\p{Script=Cyrillic}/u.test(sign)),
);

/** Digits that stand for a letter in a word: `1gn0re`. */
export const digitsAsLetters = (text: string): string =>
  text.replace(/[\p{L}\d]{1,4096}/gu, (word) =>
    /\p{L}/u.test(word) ? through(word, DIGITS) : word,
  );

/** What is left of a name when everything goes that an eye passes over: its case, its signs between, and letters that look alike. */
export const skeleton = (name: string): string =>
  folded(digitsAsLetters(latin(name)))
    .replaceAll("rn", "m")
    .replaceAll("vv", "w")
    .replaceAll("l", "i")
    .replace(/[^\p{L}\p{N}]/gu, "");
