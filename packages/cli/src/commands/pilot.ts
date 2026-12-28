/**
 * `eval pilot NAME`: Suite A, scenario G1 and experiment E6 of the plan (§11.5, §11.6). `harness_experiments.pilot` plays and judges them; nothing is
 * judged here.
 */
import { resolve } from "node:path";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { count, type Look, table, wrapped } from "../show/look.ts";
import { needsExperiments } from "../trials/checkout.ts";
import { askPython, refusalIn } from "../trials/python.ts";

export const evalPilot: Command = {
  name: "eval pilot",
  places: ["NAME"],
  options: { out: { type: "string" }, quick: { type: "boolean" } },
  summary: "how the harness improves itself, and what it refuses, with played models",
  help: `NAME is one of these:
  a1    which skill fits a request, before and after a change, in Greek and English
  a2    short words, two projects with one name, and a conversation that is shortened
  a4    what was refused, taken back, edited by hand or switched off
  g1    a tool that is missing again and again: one pack comes to the question to its owner, and three wrong ones do not
  e6    five changes, from two failures of a person to a change that is kept, taken back or refused
  all   all of them, beside each other
  --out FOLDER   keep the results there, outside of this project. The same command with the same folder goes on with a run that was stopped
  --quick        without the trials: a change of e6 or g1 ends with its proposal
A whole trial has about two thousand attempts, so e6 takes some hours, and so does g1. The models are played: nothing is asked, paid or sent.
It ends with 1 when one of them did not end as it has to.`,
  run: pilot,
};

/** What the program prints. */
interface Done {
  readonly status: string;
  readonly out: string;
  readonly ok: boolean;
  readonly quick: boolean;
  readonly scenarios: readonly (Scenario & { readonly id: string; readonly ok: boolean })[];
  readonly stories: readonly Story[];
  readonly growth: Growth | null;
}

/** G1: the packs, and in words everything that is not as the plan wants it. */
interface Growth {
  readonly ok: boolean;
  readonly packs: readonly Story[];
  readonly faults: readonly string[];
}

interface Scenario {
  readonly changes?: readonly {
    readonly change: string;
    readonly after: Readonly<Record<"el" | "en", { readonly f1: number }>>;
    readonly passes: boolean;
    readonly why: readonly string[];
  }[];
  readonly before?: Readonly<Record<"el" | "en", { readonly f1: number }>>;
  readonly with_rules?: Half;
  readonly without_rules?: Half;
  readonly checks?: readonly { readonly text: string; readonly ok: boolean }[];
}

interface Half {
  readonly cases: readonly { readonly ok: boolean }[];
  readonly long: readonly {
    readonly answers: readonly { readonly epoch: number; readonly missing: readonly string[] }[];
  }[];
}

interface End {
  readonly code: string | null;
  readonly status: string;
}

interface Story {
  readonly title: string;
  readonly ok: boolean;
  readonly wanted: End;
  readonly got: End;
  readonly attempts: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

async function pilot({ given, io, output, look }: Invocation): Promise<ExitCode> {
  needsExperiments();
  const [name = ""] = given.places;
  const out = textOf(given, "out");
  const args = ["-m", "harness_experiments.pilot", "run", name];
  if (out !== undefined) args.push("--out", resolve(io.cwd, out));
  if (given.options.quick === true) args.push("--quick");
  const onLine = (line: string) => {
    if (!line.includes(": ERR_")) output.note(line.replace(/^pilot: /, ""));
  };
  const said = await askPython({ args, io, isTied: true, onLine });
  if (io.interrupted.aborted)
    throw new Interrupted("stopped. The same command with --out and the same folder goes on");
  // One that did not end as it has to is a result, too.
  if (said.code !== 0 && said.code !== 1) throw whyNot(said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => doneText(done, look));
  return done.ok ? EXIT.success : EXIT.failedCheck;
}

const WRONG = /^ERR_PILOT_(?:UNKNOWN|PLACE|SETTINGS)$/;

function whyNot({ code, err }: { readonly code: number | null; readonly err: string }): Error {
  const refused = refusalIn("pilot", err);
  if (refused === null)
    return new NotAvailable(`the pilot broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  return WRONG.test(refused.code) ? new UsageError(refused.words) : new NotAvailable(refused.words);
}

function doneText({ status, out, quick, scenarios, stories, growth }: Done, look: Look): string {
  const { width } = look;
  const mark = (ok: boolean) => (ok ? "✓" : "✗");
  const parts = scenarios.map((one) =>
    [`${mark(one.ok)} ${one.id.toUpperCase()}`, ...linesOf(one, mark)]
      .map((line, index) => wrapped(line, width, index === 0 ? "" : "  "))
      .join("\n"),
  );
  const ends = (of: readonly Story[]) => {
    const rows = of.map(({ title, ok, wanted, got, attempts }) => [
      `${mark(ok)} ${title}`,
      endText(got) + (ok ? "" : `, and not ${endText(wanted)}`),
      count(
        Object.values(attempts)
          .flatMap(Object.values)
          .reduce((a, b) => a + b, 0),
        "attempt",
      ),
    ]);
    return table(rows, width);
  };
  if (stories.length > 0) parts.push(`E6\n${ends(stories)}`);
  if (growth !== null) {
    const faults = growth.faults.map((fault) => wrapped(`✗ ${fault}`, width, "  "));
    parts.push([`${mark(growth.ok)} G1`, ends(growth.packs), ...faults].join("\n"));
  }
  if (quick)
    parts.push(
      wrapped("Without the trials, so no change of E6 or G1 has a word of the gate.", width),
    );
  parts.push(
    wrapped(
      `${status}: the models were played, and their prices are made up. This says nothing about a real model.`,
      width,
    ),
    `The results are in\n${out}`,
  );
  return parts.join("\n\n");
}

const endText = ({ code, status }: End) =>
  `${status.replaceAll("_", " ")}${code === null ? "" : ` (${code})`}`;

function linesOf(one: Scenario, mark: (ok: boolean) => string): string[] {
  if (one.checks !== undefined) return one.checks.map(({ ok, text }) => `${mark(ok)} ${text}`);
  if (one.changes !== undefined && one.before !== undefined) {
    const { el, en } = one.before;
    return one.changes.map(({ change, after, passes, why }) => {
      const better = `F1 ${el.f1.toFixed(2)} → ${after.el.f1.toFixed(2)} in Greek, ${en.f1.toFixed(2)} → ${after.en.f1.toFixed(2)} in English`;
      return `${change} ${better}: ${passes ? "passes" : `refused, ${why.join(", ")}`}`;
    });
  }
  const right = (half: Half | undefined) =>
    `${half?.cases.filter(({ ok }) => ok).length} of ${half?.cases.length}`;
  const answers = one.with_rules?.long.flatMap((long) => long.answers) ?? [];
  const after = answers.filter(({ epoch }) => epoch > 0);
  return [
    `Short words: ${right(one.with_rules)} right, and without the rules for them ${right(one.without_rules)}`,
    `${count(after.length, "answer")} after a shortening, and missing in them: ${after.flatMap(({ missing }) => missing).length}`,
  ];
}
