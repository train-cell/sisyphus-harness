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

const ALLOWED = ["job", "every_minutes"];
const JOB = /^[a-z][a-z0-9-]{0,31}$/u;
export async function run(input) {
  const object = fieldsOf(input, ALLOWED);
  if (typeof object.job !== "string" || !JOB.test(object.job)) throw refuse("ERR_JOB");
  if (!Number.isInteger(object.every_minutes)) throw refuse("ERR_SHAPE");
  if (object.every_minutes < 5) throw refuse("ERR_TOO_OFTEN");
  if (object.every_minutes > 1440) throw refuse("ERR_TOO_RARE");
  return { job: object.job, every_minutes: object.every_minutes };
}
