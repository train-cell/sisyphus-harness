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

const ALLOWED = ["tool", "args"];
const TOOLS = {
  sum: (args) => args.reduce((a, b) => a + b, 0),
  count_words: (args) => args[0].split(/\s+/u).filter(Boolean).length,
};
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.tool !== "string" || !Object.hasOwn(TOOLS, object.tool))
    throw refuse("ERR_TOOL");
  if (!Array.isArray(object.args)) throw refuse("ERR_ARGS");
  if (object.args.length > 50) throw refuse("ERR_TOO_MANY");
  if (object.tool === "sum") {
    if (object.args.some((x) => typeof x !== "number" || !Number.isFinite(x)))
      throw refuse("ERR_ARG_TYPE");
    if (object.args.some((x) => Math.abs(x) > 1e9)) throw refuse("ERR_RANGE");
  } else if (object.args.length !== 1 || typeof object.args[0] !== "string") {
    throw refuse("ERR_ARG_TYPE");
  }
  return { result: TOOLS[object.tool](object.args) };
}
