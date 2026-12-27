/**
 * `check-changes [BASE]`: somebody who has not seen the work reads what the person has changed, before others do (extras §2). It is an ordinary
 * run in a conversation of its own, with the question of the critic (plan §8.3) and tools that only read. What it finds counts only when it
 * names a place of the change.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { gitIn } from "@harness/context";
import {
  type Finding,
  findingsIn,
  ownChangesQuestion,
  SEVERITIES,
  type Shown,
  shownIn,
} from "@harness/orchestrator";
import { oneLine } from "@harness/tools/text";
import { readArguments, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hung } from "../show/look.ts";
import { Paper } from "../tui/paper.ts";
import { BUDGET_HELP, BUDGET_OPTIONS } from "../work/budget.ts";
import { chooseProject } from "../work/choose.ts";
import { type OwnChanges, ownChanges, type Since, wordOf } from "../work/own-changes.ts";
import { run } from "./run.ts";

/** Rules of the project for whoever reads a change. More of them than this are not read. */
const RULES = "REVIEW.md";
const RULE_LINES = 200;
/** These are handed on to the run as they were given. */
const HANDED_ON = ["model", "prefer", ...Object.keys(BUDGET_OPTIONS)] as const;

export const checkChanges: Command = {
  name: "check-changes",
  places: ["BASE?"],
  options: {
    staged: { type: "boolean" },
    path: { type: "string", multiple: true },
    project: { type: "string", short: "C" },
    model: { type: "string" },
    prefer: { type: "string" },
    "local-only": { type: "boolean" },
    ...BUDGET_OPTIONS,
  },
  summary: "a second look at what you have changed, before others read it",
  help: `A model that has not seen the work reads your change and the files around it, and says what is wrong and where. It changes nothing and starts no
command. Without BASE it reads what is not committed, new files too. With BASE (main, a commit, HEAD~3) everything since the work went
away from there. ${RULES} in the project says what a review should look at. A closed file such as .env is not read.

  --staged            only what is staged
  --path PATTERN      only these files, for example "src/**". Can be given more than once
  -C, --project DIR   the project (the folder you are in)
  --model NAME        PROVIDER/MODEL. Best one that has not done the work
  --prefer WAY        economy, balanced or thorough
  --local-only        nothing of it leaves this computer
${BUDGET_HELP}

It ends with 0 when nothing important was found, and with 1 when something was.`,
  run: check,
};

async function check(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const since = sinceOf(given);
  const found = await chooseProject(invocation, textOf(given, "project"), "");
  const { root } = found.ref;
  const changes = await ownChanges(gitIn(root), since).catch((error: unknown) => {
    if (error instanceof UsageError) throw error;
    const { stderr = "" } = error as { stderr?: string };
    throw new UsageError(
      `git cannot say what is changed here: ${oneLine(stderr.trim() || String(error), 200)}`,
    );
  });
  const files = [...changes.known, ...changes.fresh];
  if (files.length === 0) {
    output.result({ files: 0, findings: [], outside: 0, run_id: null }, () => nothingText(since));
    return EXIT.success;
  }
  output.note(
    look.quiet(`· ${files.length === 1 ? "one file is" : `${files.length} files are`} changed`),
  );
  const hasRules = await isFile(join(root, RULES));
  const goal = ownChangesQuestion({
    change: wordOf(since),
    rules: hasRules ? `@${RULES}:1-${RULE_LINES}` : null,
    language: languageOf(io.env) === "el" ? "Greek" : "English",
  });
  const paper = new Paper({
    ...{ form: "json", io, kernel, look, cwd: root, stop: io.interrupted },
    onNote: (text, tone) =>
      output.note(tone === "quiet" ? look.quiet(`· ${text}`) : look.warn(text)),
  });
  const words = [
    ...["--project", root, "--mode", "ask", "--tools", "read,search", "--kind", "review"],
    "--no-servers",
    ...HANDED_ON.flatMap((name) => {
      const value = given.options[name];
      return typeof value === "string" ? [`--${name}`, value] : [];
    }),
    ...(given.options["local-only"] === true ? ["--local-only"] : []),
  ];
  const inner = paper.invocation(readArguments(run, [...words, "--", goal]));
  const exit = await run.run({ ...inner, look });
  const told = JSON.parse(paper.text || "{}") as {
    readonly run_id?: string;
    readonly answer?: string;
    readonly usage?: unknown;
  };
  // The run has said why it has no answer.
  if (exit !== EXIT.success) return exit;
  const said = findingsIn(told.answer ?? "");
  if (said === null)
    throw new NotAvailable(
      `the model has read the change, and its answer had no findings that can be read. Look at it with: explain ${told.run_id ?? ""}`,
    );
  const placed = said.filter(isIn(await shownOf(changes), new Set(changes.fresh)));
  const findings = placed.toSorted(
    (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
  );
  const outside = said.length - findings.length;
  output.result(
    { files: files.length, findings, outside, run_id: told.run_id ?? null, usage: told.usage },
    () => findingsText(findings, files.length, outside, look.width),
  );
  return findings.some(({ severity }) => severity !== "low") ? EXIT.failedCheck : EXIT.success;
}

function sinceOf(given: Invocation["given"]): Since {
  const [base = null] = given.places;
  const isStaged = given.options.staged === true;
  if (isStaged && base !== null)
    throw new UsageError("--staged is about the last commit, so it takes no BASE");
  if (base !== null && /\s/u.test(base))
    throw new UsageError(`${JSON.stringify(base)} is no branch and no commit`);
  const paths = given.options.path;
  const all = Array.isArray(paths) ? paths.map(String) : [];
  const wrong = all.find((path) => path.trim() === "" || /\s/u.test(path) || path.startsWith(":"));
  if (wrong !== undefined)
    throw new UsageError(
      `${JSON.stringify(wrong)} is no pattern for files. Put ? in the place of a blank`,
    );
  return { kind: isStaged ? "staged" : "diff", base, paths: all };
}

const shownOf = async ({ known, patch }: OwnChanges): Promise<Shown> =>
  shownIn(await patch(known), known);

/** A new file is all change. Of any other one the lines that git shows count, with the ones around them. */
const isIn =
  (shown: Shown, fresh: ReadonlySet<string>) =>
  ({ file, line }: Finding): boolean =>
    fresh.has(file)
      ? line > 0
      : (shown.get(file) ?? []).some(([from, to]) => line >= from && line <= to);

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isFile(),
    () => false,
  );

const nothingText = ({ kind, base }: Since): string =>
  base !== null
    ? `Nothing is changed since ${base}.`
    : kind === "staged"
      ? "Nothing is staged."
      : "Nothing is changed that is not committed. Name a branch to look at all of your work, for example: check-changes main";

function findingsText(
  findings: readonly Finding[],
  files: number,
  outside: number,
  width: number,
): string {
  const where = files === 1 ? "one file" : `${files} files`;
  const list = findings.map(({ file, line, severity, what, effect, repair }) =>
    [
      `${severity}  ${file}:${line}`,
      ...[what, effect, repair]
        .filter((text) => text !== "")
        .map((text) => `  ${hung(text, width - 2)}`),
    ].join("\n"),
  );
  const more =
    outside === 0
      ? []
      : [
          `${outside === 1 ? "One finding" : `${outside} findings`} named no place in the change, and ${outside === 1 ? "is" : "are"} left out.`,
        ];
  // A model that has found nothing has not shown that nothing is wrong.
  const head = findings.length === 0 ? [`Nothing was found in ${where}.`] : [];
  return [...head, ...list, ...more].join("\n\n");
}
