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

const ALLOWED = ["job", "every_minutes", "text"];
const JOB = /^[a-z][a-z0-9-]{0,31}$/u;
const HOUR = 60;
const DAY = 24 * HOUR;

/** The cron expression of an interval, or null when no expression says it: every 7 minutes would start again at each full hour. */
function expressionOf(minutes) {
  if (minutes < HOUR) return HOUR % minutes === 0 ? `*/${minutes} * * * *` : null;
  if (minutes === DAY) return "0 0 * * *";
  if (minutes % HOUR !== 0 || DAY % minutes !== 0) return null;
  return minutes === HOUR ? "0 * * * *" : `0 */${minutes / HOUR} * * *`;
}

/** The answer is a job as the scheduler takes it: when it runs, and the blueprint of what it does. It sets up nothing by itself. */
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.job !== "string" || !JOB.test(object.job)) throw refuse("ERR_JOB");
  if (!Number.isInteger(object.every_minutes)) throw refuse("ERR_SHAPE");
  if (object.every_minutes < 5) throw refuse("ERR_TOO_OFTEN");
  if (object.every_minutes > DAY) throw refuse("ERR_TOO_RARE");
  const expression = expressionOf(object.every_minutes);
  if (expression === null) throw refuse("ERR_UNEVEN");
  return {
    job: object.job,
    expression,
    blueprint: { format: "cron_blueprint/1", kind: "remind", text: textOf(object.text, 500) },
  };
}
