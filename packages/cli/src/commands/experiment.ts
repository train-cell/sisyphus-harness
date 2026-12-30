/**
 * `eval experiment NAME`: the experiments of plan §11.6. `harness_experiments` runs and counts them; nothing is counted here. It also holds the
 * budget of a run with a model of the person, and asks for the yes at the terminal of this program.
 */
import { resolve } from "node:path";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { BudgetGone, Interrupted, NotAvailable, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { cells, count, duration, type Look, table, wrapped } from "../show/look.ts";
import { needsExperiments } from "../trials/checkout.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { dollarsIn } from "../work/budget.ts";

export const evalExperiment: Command = {
  name: "eval experiment",
  places: ["NAME"],
  options: {
    ...{ out: { type: "string" }, quick: { type: "boolean" } },
    ...{ model: { type: "string" }, small: { type: "string" } },
    ...{ "max-cost": { type: "string" }, "max-tokens": { type: "string" } },
    "max-minutes": { type: "string" },
  },
  summary:
    "one of the experiments e1 to e5, with played models or with one of yours, or all of them",
  help: `NAME is e1, e2, e3, e4, e5 or all.
  --out FOLDER   keep the results there. The same command with the same folder goes on with a run that was stopped
  --quick        one task, once with each arm: only whether it works
  --model NAME   PROVIDER/MODEL that you have set up does the tasks. Without it the models are played
  --small NAME   the small one beside it. Only e3 compares two models
  --max-cost USD                        your budget for all of it, for a model that costs money
  --max-tokens N and --max-minutes N    the same for a model on this computer, which costs nothing
Without --model nothing is asked, paid or sent. So the result shows how the program behaves, and says nothing about a model.
With it you see first how many calls, tokens and dollars it can be at most, and it begins only after your yes at the terminal. No attempt begins
that could need more than what is left of the budget. The same command with a higher one goes on.
The settings are registered before the first attempt, and after it no other settings are taken.`,
  run: experiment,
};

/** What the program prints. Null is unknown, never zero. */
interface Done {
  readonly status: string;
  readonly out: string;
  readonly experiments: readonly Experiment[];
}

interface Experiment {
  /** The models of the person that have answered. Empty when they were played. */
  readonly asked: readonly string[];
  readonly id: string;
  readonly title: string;
  readonly is_quick: boolean;
  readonly registration_sha256: string;
  readonly tasks: number;
  readonly repetitions: number;
  readonly arms: readonly Arm[];
  readonly verdicts: readonly {
    readonly candidate: string;
    readonly verdict: string;
    readonly reasons: readonly string[];
  }[];
  readonly overhead: { readonly elapsed_ms: number; readonly program_ms: number | null };
  readonly left_out: readonly unknown[];
}

interface Arm {
  readonly arm: string;
  readonly attempts: number;
  readonly solved: number;
  readonly timed_out: number;
  readonly program_ms_middle: number | null;
  readonly fresh_tokens: number | null;
  readonly cached_tokens: number | null;
  readonly output_tokens: number | null;
  readonly usd: number | null;
  readonly calls: number | null;
  readonly repeated: number | null;
  readonly helpers: number | null;
  /** What this experiment counts beside the usual numbers, by name. */
  readonly specials: Readonly<Record<string, number | null>>;
}

async function experiment({ given, io, kernel, output, look }: Invocation): Promise<ExitCode> {
  needsExperiments();
  const [name = ""] = given.places;
  const out = textOf(given, "out");
  const args = ["-m", "harness_experiments", "run", name];
  if (out !== undefined) args.push("--out", resolve(io.cwd, out));
  if (given.options.quick === true) args.push("--quick");
  const model = textOf(given, "model");
  const live = {
    ...{ model, small: textOf(given, "small"), "max-cost": dollarsIn(given) },
    ...{ "max-tokens": numberOf(given, "max-tokens") },
    ...{ "max-minutes": numberOf(given, "max-minutes") },
  };
  for (const [option, value] of Object.entries(live))
    if (value !== undefined) args.push(`--${option}=${value}`);
  const tell = (line: string) => output.note(line.replace(/^experiments: /, ""));
  const refusals: string[] = [];
  const onLine = (line: string) => {
    if (line.includes(": ERR_")) refusals.push(line);
    else tell(line);
  };
  const said = await askPython({
    ...{ args, io, onLine, isAsking: model !== undefined && hasPerson(io) },
    // Where the person has set up the model.
    env: { ...process.env, APP_HOME: kernel.appHome },
  });
  if (io.interrupted.aborted)
    throw new Interrupted("stopped. The same command with --out and the same folder goes on");
  // The last one becomes the error. With `all` it only names who broke off, and the ones before it say why.
  for (const line of refusals.slice(0, -1)) tell(line);
  if (said.code !== 0) throw whyNot(said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => doneText(done, look));
  return EXIT.success;
}

const WRONG = /^ERR_EXPERIMENT_(?:UNKNOWN|CHANGED|SETTINGS|MODEL|BUDGET)$/;
const NO_YES = /^ERR_EXPERIMENT_(?:YES|NO)$/;
const NO_BUDGET = "ERR_EXPERIMENT_SPENT";

function whyNot({ code, err }: { readonly code: number | null; readonly err: string }): Error {
  const refused = refusalIn("experiments", err);
  if (refused === null)
    return new NotAvailable(`the experiment broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  const { code: why, words } = refused;
  if (WRONG.test(why)) return new UsageError(words);
  if (NO_YES.test(why)) return new PersonNeeded(words);
  return why === NO_BUDGET ? new BudgetGone(words) : new NotAvailable(words);
}

const shown = (value: number | null, how: (value: number) => string) =>
  value === null ? "unknown" : how(value);
const whole = (value: number) => Math.round(value).toLocaleString("en");
const amount = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });

const COST = "cost";
const ROWS: readonly (readonly [string, (arm: Arm) => string])[] = [
  ["solved", ({ solved, attempts }) => `${solved} of ${attempts}`],
  ["ran out of time", ({ timed_out }) => whole(timed_out)],
  ["time, middle", ({ program_ms_middle }) => shown(program_ms_middle, duration)],
  ["fresh tokens", ({ fresh_tokens }) => shown(fresh_tokens, whole)],
  ["cached tokens", ({ cached_tokens }) => shown(cached_tokens, whole)],
  ["written tokens", ({ output_tokens }) => shown(output_tokens, whole)],
  [COST, ({ usd }) => shown(usd, (value) => `$${value.toFixed(4)}`)],
  ["calls of tools", ({ calls }) => shown(calls, whole)],
  ["sent again", ({ repeated }) => shown(repeated, whole)],
  ["helpers", ({ helpers }) => shown(helpers, whole)],
];

function whoAnswered(experiments: readonly Experiment[]): string {
  const asked = experiments.flatMap((one) => one.asked);
  if (asked.length === 0)
    return "the models were played, and their prices and speed are made up. This says nothing about a real model.";
  const [has, their] = asked.length === 1 ? ["has", "its"] : ["have", "their"];
  return `${asked.join(" and ")} ${has} answered, by ${their} settings of today. It says nothing about another model.`;
}

function doneText({ status, out, experiments }: Done, look: Look): string {
  return [
    ...experiments.flatMap((one) => [experimentText(one, look), ""]),
    wrapped(`${status}: ${whoAnswered(experiments)}`, look.width),
    `The results are in\n${out}`,
  ].join("\n");
}

function experimentText(done: Experiment, look: Look): string {
  const { overhead } = done;
  const size = `${count(done.tasks, "task")}, ${count(done.repetitions, "time")} with each arm`;
  const own = shown(overhead.program_ms, (ms) => duration(overhead.elapsed_ms - ms));
  return [
    wrapped(`${done.id.toUpperCase()} · ${done.title}`, look.width),
    wrapped(
      `${size}${done.is_quick ? ", a quick look" : ""}. Registered as ${done.registration_sha256.slice(0, 12)}`,
      look.width,
    ),
    "",
    armsText(done, look),
    "",
    ...done.verdicts.map(({ candidate, verdict, reasons }) =>
      wrapped(
        `${candidate}: ${verdict}${reasons.length === 0 ? "" : `. ${reasons.join("; ")}`}`,
        look.width,
      ),
    ),
    wrapped(
      `The experiment itself took ${own} beside the program. ${count(done.left_out.length, "attempt")} ended early or were left out`,
      look.width,
    ),
  ].join("\n");
}

/** A column for each arm. Where their names do not fit beside each other, letters stand for them. */
function armsText({ arms, asked }: Experiment, look: Look): string {
  const isPlayed = asked.length === 0;
  const rows = [
    ...ROWS.map(([name, value]) => [
      name === COST && isPlayed ? `${COST}, made up` : name,
      ...arms.map(value),
    ]),
    ...Object.keys(arms[0]?.specials ?? {}).map((name) => [
      name.replaceAll("_", " "),
      ...arms.map(({ specials }) => shown(specials[name] ?? null, amount)),
    ]),
  ];
  const names = arms.map(({ arm }) => arm);
  const whole = table([["", ...names], ...rows], Number.POSITIVE_INFINITY);
  if (whole.split("\n").every((line) => cells(line) <= look.width)) return whole;
  const letters = names.map((_, index) => String.fromCharCode("A".charCodeAt(0) + index));
  return [
    ...names.map((name, index) => `${letters[index]}: ${name}`),
    "",
    table([["", ...letters], ...rows], look.width),
  ].join("\n");
}
