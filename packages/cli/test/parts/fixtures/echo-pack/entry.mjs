// Gives back the text of one tool, `echo`, and refuses the inputs that the rules below name. Each refusal carries its code, which
// the conformance kit checks against cases.json. The input is {tool, args}: `tool` is a name of tools.json, and `args` fits its schema.
//
// The words below that the cases do not name are for the tests of the way a program ends: "which" gives the version, "wait" answers
// after some seconds, "inside" answers with {ok: false} in its value, "crash" throws, and "forever" never ends; "quit" ends the process without an answer.
const VERSION = 1;
const refuse = (code) => Object.assign(new Error(code), { code });

const MAX_TEXT = 200;

/** The input must be an object with only the allowed fields. */
function fieldsOf(input, allowed) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw refuse("ERR_FIELD");
  return input;
}

export async function run(input) {
  const object = fieldsOf(input, ["tool", "args"]);
  if (object.tool !== "echo") throw refuse("ERR_TOOL");
  if (typeof object.args !== "object" || object.args === null || Array.isArray(object.args))
    throw refuse("ERR_ARGS");
  const args = fieldsOf(object.args, ["text"]);
  if (typeof args.text !== "string") throw refuse("ERR_ARG_TYPE");
  if ([...args.text].length > MAX_TEXT) throw refuse("ERR_TOO_LONG");
  if ([...args.text].some((sign) => sign.charCodeAt(0) < 32 || sign.charCodeAt(0) === 127))
    throw refuse("ERR_TEXT");
  if (args.text === "which") return { version: VERSION };
  if (args.text === "wait") {
    // Eight seconds, under the wall limit of a tool pack (ten: WALL_MS in packages/cli/src/parts/toolpacks.ts): the tests of a run that waits make
    // their change in that time.
    await new Promise((done) => setTimeout(done, 8_000));
    return { echo: args.text };
  }
  if (args.text === "inside") return { ok: false, echo: args.text };
  if (args.text === "crash") throw new Error("the program breaks");
  if (args.text === "quit") process.exit(3);
  if (args.text === "forever") for (;;);
  return { echo: args.text };
}
