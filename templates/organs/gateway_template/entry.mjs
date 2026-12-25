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

const ALLOWED = ["channel", "chat_id", "message", "key"];
/** The longest part of each channel, in letters as a person counts them. */
const CHANNELS = { chat: 400, email: 2000 };
const WORD = /^[^\s\p{Cc}\p{Cf}]{1,200}$/u;

/** Cuts a text into parts of at most `most` letters, between two words when there is a space, and never inside a letter. */
function partsOf(text, most) {
  const parts = [];
  let rest = [...new Intl.Segmenter("el").segment(text)].map(({ segment }) => segment);
  while (rest.length > most) {
    const space = rest.lastIndexOf(" ", most);
    const end = space > 0 ? space : most;
    parts.push(rest.slice(0, end).join(""));
    rest = rest.slice(space > 0 ? end + 1 : end);
  }
  return [...parts, rest.join("")].filter((part) => part.trim() !== "");
}

/** The answer is the message as the gateways of the harness take it. Nothing is sent from here: a plugin in the sandbox has no network. */
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.channel !== "string" || !Object.hasOwn(CHANNELS, object.channel))
    throw refuse("ERR_CHANNEL");
  for (const id of [object.chat_id, object.key])
    if (typeof id !== "string" || !WORD.test(id)) throw refuse("ERR_ID");
  const text = textOf(object.message, 4000);
  return {
    channel: object.channel,
    chat_id: object.chat_id,
    parts: partsOf(text, CHANNELS[object.channel]),
    idempotency_key: object.key,
  };
}
