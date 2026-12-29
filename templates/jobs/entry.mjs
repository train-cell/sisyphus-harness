// The program of a job that the harness offers, because its person asks for the same work again and again (plan §11.5, G1). No model writes a
// letter of it: it is the same in every such part, and what differs stands beside it in blueprint.json. It says what the job would do, when it
// would come and what it could touch. It starts nothing and registers nothing, and it changes nothing of what the file says.
import { readFileSync } from "node:fs";

const refuse = (code) => Object.assign(new Error(code), { code });
const need = (ok, code) => {
  if (!ok) throw refuse(code);
};
const isObject = (one) => typeof one === "object" && one !== null && !Array.isArray(one);
const only = (one, names) => Object.keys(one).every((key) => names.includes(key));
const two = (number) => String(number).padStart(2, "0");

const job = JSON.parse(readFileSync(new URL("./blueprint.json", import.meta.url), "utf8"));
const [minute, hour, , , weekdays] = job.when.expression.split(" ");
/** Monday is 1. */
const days = [1, 2, 3, 4, 5, 6, 7].filter(
  (day) =>
    weekdays === "*" ||
    weekdays.split(",").some((part) => {
      const [first, last = first] = part.split("-").map(Number);
      return first <= day && day <= last;
    }),
);

/** The first moment of the job after another moment. The clock of its zone counts, so summer time moves nothing for the person. */
function next(after) {
  need(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(after), "ERR_NOT_UTC");
  let from;
  try {
    from = Temporal.Instant.from(after).toZonedDateTimeISO(job.when.timezone);
  } catch {
    throw refuse("ERR_NO_SUCH_MOMENT");
  }
  for (let day = 0; ; day += 1) {
    const at = from
      .toPlainDate()
      .add({ days: day })
      .toZonedDateTime({ timeZone: from.timeZoneId, plainTime: `${two(hour)}:${two(minute)}` });
    if (days.includes(at.dayOfWeek) && at.epochMilliseconds > from.epochMilliseconds)
      return at.toInstant().toString();
  }
}

const SAYS = {
  time: () => `${two(hour)}:${two(minute)}`,
  days: () => days,
  timezone: () => job.when.timezone,
  changes: () => (job.mode === "plan" ? "nothing" : "a copy of the project"),
  places: () => job.editable_scope,
  tools: () => job.tool_classes,
  limits: () => job.caps,
  minutes: () => job.deadline_minutes,
  providers: () => job.privacy,
  next,
};

export async function run(input) {
  need(isObject(input), "ERR_SHAPE");
  need(only(input, ["tool", "args"]), "ERR_FIELD");
  need(input.tool === "about_the_job", "ERR_TOOL");
  const { args } = input;
  need(isObject(args), "ERR_ARGS");
  need(only(args, ["about", "after"]), "ERR_FIELD");
  const { about, after } = args;
  need(typeof about === "string", "ERR_ARG_TYPE");
  need(Object.hasOwn(SAYS, about), "ERR_RANGE");
  need(!("after" in args) || typeof after === "string", "ERR_ARG_TYPE");
  need((after ?? "").length <= 20, "ERR_TOO_LONG");
  // Only the next moment is a question about a time.
  need((about === "next") === "after" in args, "ERR_AFTER");
  return { about, says: SAYS[about](after) };
}
