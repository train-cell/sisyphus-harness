/** `eval experiment NAME`: the experiments of plan §11.6. `harness_experiments` runs and counts them; nothing is counted here. */
import { resolve } from "node:path";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { cells, count, duration, type Look, table, wrapped } from "../show/look.ts";
import { needsExperiments } from "../trials/checkout.ts";
import { askPython, refusalIn } from "../trials/python.ts";

export const evalExperiment: Command = {
  name: "eval experiment",
  places: ["NAME"],
  options: { out: { type: "string" }, quick: { type: "boolean" } },
  summary: "one of the experiments e1 to e5, or all of them, with played models",
  help: `NAME is e1, e2, e3, e4, e5 or all.
  --out FOLDER   keep the results there. The same command with the same folder goes on with a run that was stopped
  --quick        one task, once with each arm: only whether it works
The models are played: nothing is asked, paid or sent. So the result shows how the program behaves, and says nothing about a model.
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

async function experiment({ given, io, output, look }: Invocation): Promise<ExitCode> {
  needsExperiments();
  const [name = ""] = given.places;
  const out = textOf(given, "out");
  const args = ["-m", "harness_experiments", "run", name];
  if (out !== undefined) args.push("--out", resolve(io.cwd, out));
  if (given.options.quick === true) args.push("--quick");
  const tell = (line: string) => output.note(line.replace(/^experiments: /, ""));
  const refusals: string[] = [];
  const onLine = (line: string) => {
    if (line.includes(": ERR_")) refusals.push(line);
    else tell(line);
  };
  const said = await askPython({ args, io, onLine });
  if (io.interrupted.aborted)
    throw new Interrupted("stopped. The same command with --out and the same folder goes on");
  // The last one becomes the error. With `all` it only names who broke off, and the ones before it say why.
  for (const line of refusals.slice(0, -1)) tell(line);
  if (said.code !== 0) throw whyNot(said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => doneText(done, look));
  return EXIT.success;
}

const WRONG = /^ERR_EXPERIMENT_(?:UNKNOWN|CHANGED|SETTINGS)$/;

function whyNot({ code, err }: { readonly code: number | null; readonly err: string }): Error {
  const refused = refusalIn("experiments", err);
  if (refused === null)
    return new NotAvailable(`the experiment broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  return WRONG.test(refused.code) ? new UsageError(refused.words) : new NotAvailable(refused.words);
}

const shown = (value: number | null, how: (value: number) => string) =>
  value === null ? "unknown" : how(value);
const whole = (value: number) => Math.round(value).toLocaleString("en");
const amount = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });

const ROWS: readonly (readonly [string, (arm: Arm) => string])[] = [
  ["solved", ({ solved, attempts }) => `${solved} of ${attempts}`],
  ["ran out of time", ({ timed_out }) => whole(timed_out)],
  ["time, middle", ({ program_ms_middle }) => shown(program_ms_middle, duration)],
  ["fresh tokens", ({ fresh_tokens }) => shown(fresh_tokens, whole)],
  ["cached tokens", ({ cached_tokens }) => shown(cached_tokens, whole)],
  ["written tokens", ({ output_tokens }) => shown(output_tokens, whole)],
  ["cost, made up", ({ usd }) => shown(usd, (value) => `$${value.toFixed(4)}`)],
  ["calls of tools", ({ calls }) => shown(calls, whole)],
  ["sent again", ({ repeated }) => shown(repeated, whole)],
  ["helpers", ({ helpers }) => shown(helpers, whole)],
];

function doneText({ status, out, experiments }: Done, look: Look): string {
  return [
    ...experiments.flatMap((one) => [experimentText(one, look), ""]),
    wrapped(
      `${status}: the models were played, and their prices and speed are made up. This says nothing about a real model.`,
      look.width,
    ),
    `The results are in\n${out}`,
  ].join("\n");
}

function experimentText(done: Experiment, look: Look): string {
  const { arms, overhead } = done;
  const size = `${count(done.tasks, "task")}, ${count(done.repetitions, "time")} with each arm`;
  const own = shown(overhead.program_ms, (ms) => duration(overhead.elapsed_ms - ms));
  return [
    wrapped(`${done.id.toUpperCase()} · ${done.title}`, look.width),
    wrapped(
      `${size}${done.is_quick ? ", a quick look" : ""}. Registered as ${done.registration_sha256.slice(0, 12)}`,
      look.width,
    ),
    "",
    armsText(arms, look),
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
function armsText(arms: readonly Arm[], look: Look): string {
  const rows = [
    ...ROWS.map(([name, value]) => [name, ...arms.map(value)]),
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
