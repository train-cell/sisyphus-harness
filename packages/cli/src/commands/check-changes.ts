/**
 * `check-changes [BASE]`: somebody who has not seen the work reads what the person has changed, before others do (extras §2). It is an ordinary
 * run in a conversation of its own, with the question of the critic (plan §8.3) and tools that only read. What it finds counts only when it
 * names a place of the change.
 */
import { join } from "node:path";
import { gitIn } from "@harness/context";
import { isInstruction } from "@harness/importers";
import {
  type Finding,
  findingsIn,
  ownChangesQuestion,
  type Shown,
  shownIn,
} from "@harness/orchestrator";
import { oneLine, visible } from "@harness/tools/text";
import { readArguments, textOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { lookAt } from "../look-at.ts";
import { hung } from "../show/look.ts";
import { usageText } from "../show/receipt.ts";
import { BUDGET_HELP, BUDGET_OPTIONS } from "../work/budget.ts";
import { chooseProject } from "../work/choose.ts";
import { type OwnChanges, ownChanges, type Since, whatOf, wordOf } from "../work/own-changes.ts";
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

It ends with 0 when nothing important was found, and with 1 when something was. When nobody could look it ends with another number.`,
  run: check,
};

async function check(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const since = sinceOf(given);
  const found = await chooseProject(invocation, textOf(given, "project"), "");
  const { root } = found.ref;
  // The places are those of now: while somebody reads, the person can commit the change.
  const { files, placeOf } = await changesOf(root, since).catch((error: unknown) => {
    if (error instanceof UsageError) throw error;
    const { stderr = "" } = error as { stderr?: string };
    throw new UsageError(
      `git cannot say what is changed here: ${oneLine(stderr.trim() || messageOf(error), 200)}`,
    );
  });
  if (files.length === 0) {
    const nothing = { files: 0, findings: [], outside: 0, unreadable: 0, unread: [], run_id: null };
    output.result(nothing, () => nothingText(since));
    return EXIT.success;
  }
  output.note(
    look.quiet(`· ${files.length === 1 ? "one file is" : `${files.length} files are`} changed`),
  );
  const isRuled = files.includes(RULES);
  if (isRuled)
    output.note(look.warn(`! ${RULES} is a part of this change, so it does not count as a rule`));
  for (const name of files.filter(isInstruction))
    output.note(
      look.warn(`! ${visible(name)} is a part of this change, and whoever reads it follows it`),
    );
  const hasRules = !isRuled && (await lookAt(join(root, RULES)))?.isFile() === true;
  const goal = ownChangesQuestion({
    change: wordOf(since),
    rules: hasRules ? `@${RULES}:1-${RULE_LINES}` : null,
    language: languageOf(io.env) === "el" ? "Greek" : "English",
  });
  // The parts of the interface are loaded only when something is to be read.
  const { Paper } = await import("../tui/paper.ts");
  // Null until the change has gone along, and then what of it did not.
  const heard: { unread: readonly string[] | null } = { unread: null };
  const lost = new AbortController();
  const begins = `attached ${whatOf(since)} (`;
  const paper = new Paper({
    ...{ form: "json", io, kernel, look, cwd: root },
    stop: AbortSignal.any([io.interrupted, lost.signal]),
    onNote: (text, tone) => {
      if (text.startsWith(begins))
        heard.unread = text
          .slice(begins.length, text.lastIndexOf("), about "))
          .split("; ")
          .slice(1);
      // Nobody has to pay for a look at nothing.
      else if (text.startsWith(`${wordOf(since)} is `)) lost.abort();
      output.note(tone === "quiet" ? look.quiet(`· ${text}`) : look.warn(text));
    },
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
  const isLost = () => lost.signal.aborted && !io.interrupted.aborted;
  const exit = await run.run({ ...inner, look }).catch((error: unknown) => {
    if (isLost()) return EXIT.interrupted;
    throw error;
  });
  const told = JSON.parse(paper.text || "{}") as {
    readonly run_id?: string;
    readonly answer?: string;
    readonly usage?: Parameters<typeof usageText>[0];
  };
  if (isLost() || (exit === EXIT.success && heard.unread === null))
    throw new NotAvailable("nobody has read the change, because nothing of it could go along");
  // The run has said why it has no answer. 1 is here the word for a finding, and there is none.
  if (exit !== EXIT.success) return exit === EXIT.failedCheck ? EXIT.unavailable : exit;
  const said = findingsIn(told.answer ?? "");
  if (said === null)
    throw new NotAvailable(
      `the model has read the change, and its answer had no findings that can be read. Look at it with: explain ${told.run_id ?? ""}`,
    );
  const findings = said.findings.flatMap(placeOf);
  const { unreadable } = said;
  const result: Result = {
    ...{ files: files.length, findings, outside: said.findings.length - findings.length },
    ...{ unreadable, unread: heard.unread ?? [], run_id: told.run_id ?? null, usage: told.usage },
  };
  output.result(result, () => findingsText(result, look.width));
  if (told.usage !== undefined) output.note(look.quiet(`· ${usageText(told.usage)}`));
  const isImportant = unreadable > 0 || findings.some(({ severity }) => severity !== "low");
  return isImportant ? EXIT.failedCheck : EXIT.success;
}

/** What `--json` gives. */
interface Result {
  readonly files: number;
  readonly findings: readonly Finding[];
  /** So many named no place in the change. */
  readonly outside: number;
  /** So many had a form that nobody can read. */
  readonly unreadable: number;
  /** What of the change the reader was not given. */
  readonly unread: readonly string[];
  readonly run_id: string | null;
  readonly usage?: unknown;
}

function sinceOf(given: Invocation["given"]): Since {
  const [base = null] = given.places;
  const isStaged = given.options.staged === true;
  if (isStaged && base !== null)
    throw new UsageError("--staged is about the last commit, so it takes no BASE");
  // The words of a message could not hold it.
  if (base !== null && /[\s"]/u.test(base))
    throw new UsageError(
      `${JSON.stringify(base)} cannot be named here. Name the commit that it stands for`,
    );
  const paths = given.options.path;
  const all = Array.isArray(paths) ? paths.map(String) : [];
  const wrong = all.find((path) => path === "" || /[\s"]/u.test(path) || path.startsWith(":"));
  if (wrong !== undefined)
    throw new UsageError(
      `${JSON.stringify(wrong)} is no pattern for files. Put ? in the place of a blank or a quotation mark`,
    );
  return { kind: isStaged ? "staged" : "diff", base, paths: all };
}

async function changesOf(root: string, since: Since) {
  const changes = await ownChanges(gitIn(root), since);
  const shown = shownIn(await changes.patch(changes.known), changes.known);
  return { files: [...changes.known, ...changes.fresh], placeOf: placesIn(changes, shown) };
}

/** A name can come back without signs that nobody sees, and in the other spelling of an accent. */
const keyOf = (name: string): string => visible(name).normalize("NFC");

/** Finds the place of a finding in the change: a line that git shows, or one around it, and any line of a file of which git shows none, such as a new one. */
function placesIn(
  { known, fresh }: Pick<OwnChanges, "known" | "fresh">,
  shown: Shown,
): (one: Finding) => Finding[] {
  const files = new Map([...known, ...fresh].map((name) => [keyOf(name), name]));
  return (one) => {
    const key = keyOf(one.file);
    // In a patch the side stands before the name.
    const file = files.get(key) ?? files.get(key.replace(/^[ab]\//u, ""));
    if (file === undefined || one.line < 1) return [];
    const lines = shown.get(file);
    const isIn = lines?.some(([from, to]) => one.line >= from && one.line <= to) ?? true;
    return isIn ? [{ ...one, file }] : [];
  };
}

const nothingText = ({ kind, base }: Since): string =>
  base !== null
    ? `Nothing is changed since ${base}.`
    : kind === "staged"
      ? "Nothing is staged."
      : "Nothing is changed that is not committed. Name a branch to look at all of your work, for example: check-changes main";

function findingsText(
  { findings, files, outside, unreadable, unread, run_id }: Result,
  width: number,
): string {
  const where = files === 1 ? "one file" : `${files} files`;
  const list = findings.map(({ file, line, severity, what, effect, repair }) =>
    [
      `${severity}  ${oneLine(file, 1_000)}:${line}`,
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
  const odd =
    unreadable === 0
      ? []
      : [
          `${unreadable === 1 ? "One finding" : `${unreadable} findings`} could not be read. Look at it with: explain ${run_id ?? ""}`,
        ];
  const rest = unread.length === 0 ? [] : [`Not read: ${unread.join("; ")}.`];
  // A model that has found nothing has not shown that nothing is wrong.
  const head = findings.length + unreadable === 0 ? [`Nothing was found in ${where}.`] : [];
  return [...head, ...list, ...more, ...odd, ...rest].join("\n\n");
}
