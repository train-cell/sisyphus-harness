/** `eval compare A B`: two arms of finished trials side by side (plan H12). The numbers come from `harness_eval`; nothing is counted here. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import type { Io } from "../io.ts";
import { duration, type Look, table, wrapped } from "../show/look.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");

export const evalCompare: Command = {
  name: "eval compare",
  places: ["A", "B"],
  options: { suite: { type: "string" } },
  summary: "two arms of finished trials side by side, task by task",
  help: `A and B are RUN:ARM: the folder of a run of the arena and the name of one of its arms. The name can be left out when the run has one arm.
  --suite FOLDER   the tasks of these runs (found below evals/ when it is not given)
It shows what happened, with bounds, and names no winner: for that something has to be declared before the run.`,
  run: compare,
};

/** What the program of `harness_eval` prints. Null is unknown, never zero. */
interface Compared {
  readonly why_no_verdict: string;
  readonly suite: { readonly tasks: number; readonly families: number };
  readonly arms: readonly ArmText[];
  readonly tasks: readonly TaskText[];
  readonly second_better: number;
  readonly second_worse: number;
  readonly same: number;
  readonly solved_difference: {
    readonly estimate: number;
    readonly at_least: number | null;
    readonly at_most: number | null;
  } | null;
  readonly notes: readonly { readonly text: string }[];
}

interface Sum {
  readonly total: number | null;
  readonly per_solved: number | null;
}

interface ArmText {
  readonly name: string;
  readonly attempts: number;
  readonly solved: number;
  readonly tokens: Sum;
  readonly cost_usd: Sum;
  readonly wall_ms: Sum;
}

interface Solved {
  readonly solved: number;
  readonly attempts: number;
}

interface TaskText {
  readonly task: string;
  readonly first: Solved;
  readonly second: Solved;
  readonly difference: number | null;
}

async function compare({ given, io, output, look }: Invocation): Promise<ExitCode> {
  const suite = textOf(given, "suite");
  const words = given.places.map((place) => resolve(io.cwd, place));
  if (suite !== undefined) words.push("--suite", resolve(io.cwd, suite));
  const said = await ask(words, io);
  if (said === null) return EXIT.interrupted;
  const result = JSON.parse(said) as Compared;
  output.result(result, () => comparedText(result, look));
  return EXIT.success;
}

/** The answer of the program, or null when the person has stopped it. */
async function ask(words: readonly string[], io: Io): Promise<string | null> {
  const python = resolve(ROOT, ".venv/bin/python");
  if (!existsSync(python)) {
    throw new NotAvailable("Python is not set up for trials. In a checkout: scripts/setup.sh");
  }
  const args = ["-m", "harness_eval.report", "compare", "--root", ROOT, ...words];
  const program = spawn(python, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  const stop = () => program.kill("SIGTERM");
  if (io.interrupted.aborted) stop();
  io.interrupted.addEventListener("abort", stop, { once: true });
  let [out, err] = ["", ""];
  program.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  program.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  const code = await new Promise<number | null>((done, fail) => {
    program.once("error", fail);
    program.once("close", done);
  }).finally(() => io.interrupted.removeEventListener("abort", stop));
  if (io.interrupted.aborted) return null;
  if (code === 0) return out;
  // `report: ERR_…: words`: the code is for a program, and the words are for a person.
  const refused = /^report: ERR_[A-Z_]+: (.+)$/m.exec(err)?.[1];
  if (refused !== undefined) throw new UsageError(refused);
  throw new NotAvailable(`the comparison broke off: ${err.trim().split("\n").at(-1) ?? code}`);
}

const unknown = "unknown";
const points = (share: number) => `${share > 0 ? "+" : ""}${(share * 100).toFixed(1)}`;
const whole = (value: number) => Math.round(value).toLocaleString("en");
const dollars = (value: number) => `$${value.toFixed(value < 1 ? 4 : 2)}`;
const shown = (value: number | null, how: (value: number) => string) =>
  value === null ? unknown : how(value);

function comparedText(result: Compared, look: Look): string {
  const [first, second] = result.arms;
  if (first === undefined || second === undefined) throw new TypeError("two arms are needed");
  const rows: [string, (arm: ArmText) => string][] = [
    ["solved", ({ solved, attempts }) => `${solved} of ${attempts}`],
    ["tokens", ({ tokens }) => shown(tokens.total, whole)],
    ["tokens for each solved", ({ tokens }) => shown(tokens.per_solved, whole)],
    ["cost", ({ cost_usd }) => shown(cost_usd.total, dollars)],
    ["cost for each solved", ({ cost_usd }) => shown(cost_usd.per_solved, dollars)],
    ["time", ({ wall_ms }) => shown(wall_ms.total, duration)],
  ];
  const differing = result.tasks.filter(({ difference }) => difference !== 0);
  const of = ({ solved, attempts }: Solved) => `${solved}/${attempts}`;
  return [
    table(
      [
        ["", `A: ${first.name}`, `B: ${second.name}`],
        ...rows.map(([name, value]) => [name, value(first), value(second)]),
      ],
      look.width,
    ),
    "",
    wrapped(
      `${result.suite.tasks} tasks of ${result.suite.families} kinds: B is better in ${result.second_better}, worse in ${result.second_worse}, the same in ${result.same}`,
      look.width,
    ),
    ...differenceText(result.solved_difference),
    ...(differing.length === 0
      ? []
      : [
          "",
          table(
            [
              ["A", "B", "task"],
              ...differing.map(({ task, first: a, second: b }) => [of(a), of(b), task]),
            ],
            look.width,
          ),
        ]),
    "",
    wrapped(`No winner: ${result.why_no_verdict}`, look.width),
    ...result.notes.map(({ text }) => wrapped(`- ${text}`, look.width)),
  ].join("\n");
}

function differenceText(effect: Compared["solved_difference"]): readonly string[] {
  if (effect === null) return ["the difference is unknown, because results are missing"];
  const { estimate, at_least, at_most } = effect;
  const bounds =
    at_least === null || at_most === null
      ? "without bounds"
      : `between ${points(at_least)} and ${points(at_most)}`;
  return [`B solves ${points(estimate)} points, ${bounds}`];
}
