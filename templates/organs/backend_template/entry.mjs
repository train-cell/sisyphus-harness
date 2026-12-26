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

const ALLOWED = ["image", "command", "minutes"];
/** An image is named by its digest: a name with a tag may be another program tomorrow. */
const IMAGE = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[0-9a-f]{64}$/u;
const MOST_WORDS = 32;

/** The answer is the command that starts one program in a container without a network, without rights and with an end. It starts nothing. */
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.image !== "string") throw refuse("ERR_IMAGE");
  if (object.image.split("/").includes("..")) throw refuse("ERR_PATH_TRAVERSAL");
  if (!IMAGE.test(object.image)) throw refuse("ERR_IMAGE");
  if (!Array.isArray(object.command) || object.command.length === 0) throw refuse("ERR_COMMAND");
  if (object.command.length > MOST_WORDS) throw refuse("ERR_TOO_MANY");
  for (const word of object.command) {
    if (typeof word !== "string" || word === "") throw refuse("ERR_COMMAND");
    const unseen = unseenIn(word);
    if (unseen !== null) throw refuse(unseen);
  }
  // The first word is a program and never an option of the runner.
  if (object.command[0].startsWith("-")) throw refuse("ERR_COMMAND");
  const { minutes } = object;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw refuse("ERR_TIME");
  const limits = ["--rm", "--network=none", "--read-only", "--cap-drop=ALL", "--pids-limit=128"];
  const safe = ["--security-opt=no-new-privileges", "--memory=1g", "--user=65534:65534"];
  return {
    words: ["docker", "run", ...limits, ...safe, object.image, ...object.command],
    timeout_ms: minutes * 60_000,
  };
}
