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

/** The refusal code of a text that a reader does not see, or null. Tab, line feed and carriage return are allowed. */
function unseenIn(text) {
  for (const char of text) {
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

const ALLOWED = ["command", "args"];
const COMMANDS = ["status", "notes"];
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (!COMMANDS.includes(object.command)) throw refuse("ERR_COMMAND");
  if (!Array.isArray(object.args)) throw refuse("ERR_SHAPE");
  if (object.args.length > 10) throw refuse("ERR_TOO_MANY");
  for (const arg of object.args) textOf(arg, 200);
  return { run: object.command, args: object.args.length };
}
