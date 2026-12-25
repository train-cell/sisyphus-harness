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

const ALLOWED = ["text"];
const MAX_CHARS = 4000;
/** Letters of one script that go into one token, roughly. Greek is cut into smaller pieces than English. */
const PER_TOKEN = [
  [/\p{Script=Latin}+/gu, 4.5],
  [/\p{Script=Greek}+/gu, 2.5],
  [/\p{Number}+/gu, 3],
];
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  const text = textOf(object.text, MAX_CHARS).normalize("NFC");
  let tokens = 0;
  let rest = text.replaceAll(/\s/gu, "");
  for (const [pattern, letters] of PER_TOKEN) {
    for (const [run] of text.matchAll(pattern)) tokens += Math.ceil([...run].length / letters);
    rest = rest.replaceAll(pattern, "");
  }
  // Every other sign counts as one: a full stop, a bracket, an emoji.
  return { words: text.split(/\s+/u).filter(Boolean).length, tokens: tokens + [...rest].length };
}
