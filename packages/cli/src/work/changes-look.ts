/**
 * One look of a model at one change (extras §2): an ordinary run in a conversation of its own, with the question of the critic (plan §8.3) and tools
 * that only read. What it finds counts only when it names a place of the change.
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
import { readArguments } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { lookAt } from "../look-at.ts";
import { hung } from "../show/look.ts";
import { usageText } from "../show/receipt.ts";
import { BUDGET_OPTIONS } from "./budget.ts";
import { type OwnChanges, ownChanges, type Since, whatOf, wordOf } from "./own-changes.ts";

/** Rules of the project for whoever reads a change. More of them than this are not read. */
export const RULES = "REVIEW.md";
export const RULE_LINES = 200;
/** These are handed on to the run as they were given. */
const HANDED_ON = ["model", "prefer", ...Object.keys(BUDGET_OPTIONS)] as const;

/** What `--json` gives. */
export interface Result {
  readonly files: number;
  readonly findings: readonly Finding[];
  /** So many lighter ones were found and are not shown, because the person wants no more (`--most`). */
  readonly not_shown: number;
  /** So many named no place in the change. */
  readonly outside: number;
  /** So many had a form that nobody can read. */
  readonly unreadable: number;
  /** What of the change the reader was not given. */
  readonly unread: readonly string[];
  readonly run_id: string | null;
  readonly usage?: unknown;
}

/** Either what was found, or how the run has ended without an answer. */
export type Looked =
  { readonly result: Result; readonly isImportant: boolean } | { readonly exit: ExitCode };

export interface LookOptions {
  readonly root: string;
  readonly since: Since;
  /** The branch, when the change is one part of a stack. */
  readonly part: string | null;
  /** No more findings than this are shown. */
  readonly most: number;
}

/** The words of git, when it cannot say what is changed. */
export const saidByGit = (error: unknown): never => {
  if (error instanceof UsageError) throw error;
  const { stderr = "" } = error as { stderr?: string };
  throw new UsageError(
    `git cannot say what is changed here: ${oneLine(stderr.trim() || messageOf(error), 200)}`,
  );
};

export async function lookedAt(
  invocation: Invocation,
  { root, since, part, most }: LookOptions,
): Promise<Looked> {
  const { io, output, look } = invocation;
  // The places are those of now: while somebody reads, the person can commit the change.
  const { files, placeOf } = await changesOf(root, since).catch(saidByGit);
  if (files.length === 0) return { result: NOTHING, isImportant: false };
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
    part,
    rules: hasRules ? `@${RULES}:1-${RULE_LINES}` : null,
    language: languageOf(io.env) === "el" ? "Greek" : "English",
  });
  const read = await readBy(invocation, { root, since, goal });
  if ("exit" in read) return read;
  const { told, unread } = read;
  const said = findingsIn(told.answer ?? "");
  if (said === null)
    throw new NotAvailable(
      `the model has read the change, and its answer had no findings that can be read. Look at it with: explain ${told.run_id ?? ""}`,
    );
  const all = said.findings.flatMap(placeOf);
  const { unreadable } = said;
  const result: Result = {
    ...{ files: files.length, findings: all.slice(0, most) },
    ...{ not_shown: Math.max(0, all.length - most), outside: said.findings.length - all.length },
    ...{ unreadable, unread, run_id: told.run_id ?? null, usage: told.usage },
  };
  if (told.usage !== undefined) output.note(look.quiet(`· ${usageText(told.usage)}`));
  // What is not shown counts as well.
  return { result, isImportant: unreadable > 0 || all.some(({ severity }) => severity !== "low") };
}

/** What a model says that has read a change, and what of the change it was not given. */
type Read =
  { readonly told: Told; readonly unread: readonly string[] } | { readonly exit: ExitCode };

interface Told {
  readonly run_id?: string;
  readonly answer?: string;
  readonly usage?: Parameters<typeof usageText>[0];
}

/** One run without a surface of its own, with tools that only read. `goal` names the change by its word, so it goes along as evidence. */
export async function readBy(
  { given, io, output, kernel, look }: Invocation,
  { root, since, goal }: { readonly root: string; readonly since: Since; readonly goal: string },
): Promise<Read> {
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
  const told = JSON.parse(paper.text || "{}") as Told;
  if (isLost() || (exit === EXIT.success && heard.unread === null))
    throw new NotAvailable("nobody has read the change, because nothing of it could go along");
  // The run has said why it has no answer. 1 is here the word for a finding, and there is none.
  if (exit !== EXIT.success) return { exit: exit === EXIT.failedCheck ? EXIT.unavailable : exit };
  return { told, unread: heard.unread ?? [] };
}

const NOTHING: Result = {
  ...{ files: 0, findings: [], not_shown: 0, outside: 0, unreadable: 0, unread: [], run_id: null },
};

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

export function findingsText(
  { findings, not_shown, files, outside, unreadable, unread, run_id }: Result,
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
  const lighter =
    not_shown === 0
      ? []
      : [
          `${not_shown === 1 ? "One more finding is" : `${not_shown} more findings are`} not shown, none of them heavier than these.`,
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
  return [...head, ...list, ...lighter, ...more, ...odd, ...rest].join("\n\n");
}
