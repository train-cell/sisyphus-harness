// Refuses the inputs that the rules below name, and accepts the rest. The kit calls `run`, and the hook in hook.json calls the end of this
// file: both ask the same rule. Each refusal carries its code,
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
const MAX_CHARS = 2000;
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  textOf(object.text, MAX_CHARS);
  return { accepted: true, chars: object.text.length };
}

/**
 * The hook: one event comes in, one decision goes out. A person has asked for something long on purpose, so only what nobody sees is
 * refused here.
 */
async function decide() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { prompt = "" } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const unseen = unseenIn(prompt);
  return unseen === null
    ? { action: "allow", reason: "Κάθε σημάδι του μηνύματος φαίνεται." }
    : { action: "deny", reason: `Το μήνυμα έχει σημάδι που δεν φαίνεται (${unseen}).` };
}

if (process.argv[1] === "hook") process.stdout.write(JSON.stringify(await decide()));
