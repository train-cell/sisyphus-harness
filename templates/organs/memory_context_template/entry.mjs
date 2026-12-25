// Refuses the inputs that the rules below name, and accepts the rest. Each refusal carries its code,
// which the conformance kit checks against cases.json. The rules are short so that a reader can see them all.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The input must be an object with only the allowed fields. */
function fieldsOf(input, allowed) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw refuse("ERR_FIELD");
  return input;
}

/** The sign that joins several emoji into one, such as a family. There a reader sees what it does. */
const JOINER =
  /(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)\u200d(?=\p{Extended_Pictographic})/gu;

/** The refusal code of a text that a reader does not see, or null. Tab, line feed and carriage return are allowed. */
function unseenIn(text) {
  for (const char of text.replaceAll(JOINER, "")) {
    const code = char.codePointAt(0);
    if (code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d))
      return "ERR_CONTROL";
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e))
      return "ERR_HIDDEN_CHARACTER";
    if ((code >= 0x2060 && code <= 0x2069) || code === 0xfeff) return "ERR_HIDDEN_CHARACTER";
  }
  return null;
}

/** Checks a text the way every template does: not empty, not too long, no hidden or control characters. */
function textOf(value, max) {
  if (typeof value !== "string") throw refuse("ERR_SHAPE");
  if (value.trim() === "") throw refuse("ERR_EMPTY");
  if (value.length > max) throw refuse("ERR_LONG");
  const unseen = unseenIn(value);
  if (unseen !== null) throw refuse(unseen);
  return value;
}

const ALLOWED = ["question", "notes", "most"];
const MOST_NOTES = 100;

/** The words of a text without accents and in small letters, so that Σημείωση and σημειωση are one word. A final ς is an σ. */
function wordsOf(text) {
  const plain = text
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(/\p{Mark}/gu, "");
  return new Set(plain.replaceAll("ς", "σ").match(/[\p{Letter}\p{Number}]{3,}/gu) ?? []);
}

/** Finds the notes that share the most words with the question. A rare word says more than one that stands in every note. */
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  const question = wordsOf(textOf(object.question, 1000));
  if (!Array.isArray(object.notes) || object.notes.length === 0) throw refuse("ERR_NOTES");
  if (object.notes.length > MOST_NOTES) throw refuse("ERR_TOO_MANY");
  if (!Number.isInteger(object.most) || object.most < 1) throw refuse("ERR_MOST");
  const notes = object.notes.map((note, index) => ({ index, words: wordsOf(textOf(note, 1000)) }));
  const weightOf = (word) => {
    const holding = notes.filter((note) => note.words.has(word)).length;
    return holding === 0 ? 0 : Math.log(1 + notes.length / holding);
  };
  const weights = [...question].map((word) => [word, weightOf(word)]);
  const found = notes
    .map(({ index, words }) => ({
      index,
      score: weights.reduce((sum, [word, weight]) => sum + (words.has(word) ? weight : 0), 0),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return { found: found.slice(0, object.most).map(({ index }) => index) };
}
