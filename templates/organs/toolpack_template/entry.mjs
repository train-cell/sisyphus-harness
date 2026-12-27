// Refuses the inputs that the rules below name, and accepts the rest. Each refusal carries its code,
// which the conformance kit checks against cases.json. The rules are short so that a reader can see them all.
// The input is {tool, args}: `tool` is a name of tools.json, and `args` is an object that fits its schema there.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The input must be an object with only the allowed fields. */
function fieldsOf(input, allowed) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw refuse("ERR_FIELD");
  return input;
}

const ALLOWED = ["tool", "args"];
const TOOLS = {
  sum: { fields: ["numbers"], run: (args) => args.numbers.reduce((a, b) => a + b, 0) },
  count_words: {
    fields: ["text"],
    run: (args) => args.text.split(/\s+/u).filter(Boolean).length,
  },
};

export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.tool !== "string" || !Object.hasOwn(TOOLS, object.tool))
    throw refuse("ERR_TOOL");
  if (typeof object.args !== "object" || object.args === null || Array.isArray(object.args))
    throw refuse("ERR_ARGS");
  const tool = TOOLS[object.tool];
  const args = fieldsOf(object.args, tool.fields);
  if (object.tool === "sum") {
    if (!Array.isArray(args.numbers)) throw refuse("ERR_ARG_TYPE");
    if (args.numbers.length > 50) throw refuse("ERR_TOO_MANY");
    if (args.numbers.some((x) => typeof x !== "number" || !Number.isFinite(x)))
      throw refuse("ERR_ARG_TYPE");
    if (args.numbers.some((x) => Math.abs(x) > 1e9)) throw refuse("ERR_RANGE");
  } else if (typeof args.text !== "string") {
    throw refuse("ERR_ARG_TYPE");
  }
  return { result: tool.run(args) };
}
