/** What a question says to the person: the exact effect, whole, with every hidden sign made visible (plan §6.2, H12, H13). */
import { type ApprovalQuestion, askedFiles } from "@harness/protocol";
import type { Question } from "@harness/tools";
import type { Row } from "../art/card.ts";
import type { Language } from "../history/language.ts";
import { duration, localTime } from "../show/look.ts";
import { networkRow } from "../show/network.ts";
import { linesOfJob } from "../show/proposed-job.ts";
import { commandText, openedOf } from "../show/question.ts";
import { everySign } from "../show/signs.ts";
import type { FileChange } from "./changes.ts";

type Values = { readonly [name: string]: unknown };

/** A question on the screen. */
export interface Shown {
  readonly runId: string;
  /** What the person decides, when it is not whether a step may happen once. */
  readonly title?: string;
  /** Closer, the whole record stands behind the same rows. */
  rows(now: number, isClose: boolean): Row[];
  /** What it would change in a file. */
  readonly change: FileChange | null;
  /** The other files of the same change. */
  readonly others?: readonly FileChange[];
  /** The words of the call when there are no lines to show, or why there are none. */
  readonly text: string | null;
  /** There is a third answer, and a row says what it means. */
  readonly always?: true;
}

/** What stands only there for whoever looks closer: the record, behind the rows that always stand there. */
export const recordIn = (rows: Shown["rows"], now: number): Row[] =>
  rows(now, true).slice(rows(now, false).length);

/** One more row in front of the record, for example what the third answer would allow. */
export const withRow =
  (rows: Shown["rows"], row: Row): Shown["rows"] =>
  (now, isClose) => [...rows(now, false), row, ...(isClose ? recordIn(rows, now) : [])];

/** What a person says to a question. `always`: they want to see what a yes to all commands like this would be. */
export type Said = boolean | "always" | null;

export interface QuestionContext {
  /** Why the rules do not decide it alone. */
  readonly reason: string;
  /** What the run may change at all. */
  readonly scope: readonly string[];
  readonly now: number;
  /** The person looks closer: the whole record. */
  readonly isClose: boolean;
  readonly language?: Language;
}

/** A question that the kernel keeps. */
export function rowsOf({ approval }: ApprovalQuestion, context: QuestionContext): Row[] {
  const payload = approval.payload as Values;
  const request = (payload.request ?? {}) as Values;
  const command = request.command as { argv?: string[]; shell?: string } | undefined;
  const folder = typeof request.folder === "string" ? request.folder : null;
  const commit = approval.base_revision?.slice(0, 12);
  const rows: Row[] = [
    command === undefined
      ? { name: "what", text: whatOf(approval) }
      : { name: "command", text: commandText(command) },
    folder === null ? { name: "where", text: approval.target } : { name: "folder", text: folder },
    ...(folder === null || approval.target === folder
      ? []
      : [{ name: "where", text: approval.target }]),
    { name: "rights", text: approval.scopes.join(", ") },
    ...networkRow(payload, context.language).map(([name, text]) => ({ name, text })),
    ...openedOf(payload.sandbox as Values | undefined).map(([name, text]) => ({ name, text })),
    ...(typeof payload.wall_ms === "number"
      ? [{ name: "at most", text: duration(payload.wall_ms) }]
      : []),
    { name: "run scope", text: scopeText(context.scope) },
    ...(context.reason === "" ? [] : [{ name: "why", text: context.reason }]),
    {
      name: "revision",
      text: `${approval.decision_revision}${commit === undefined ? "" : `, at the commit ${commit}`}`,
    },
    { name: "ends", text: endText(approval.expires_at_utc, context.now) },
  ];
  if (context.isClose) rows.push(...recordOf(approval));
  return rows.map((row) => ({ ...row, text: everySign(row.text) }));
}

/** Of a change the files stand below with their lines, so their names are enough here. */
function whatOf(approval: ApprovalQuestion["approval"]): string {
  const asked = askedFiles(approval);
  if (asked === null) return approval.summary;
  return `${asked.tool} ${asked.files.map(({ path }) => path).join(", ")}`;
}

/** A job that a run proposes. It belongs to no run, and a yes here is a yes to the same words as in the terminal, whole. */
export function rowsOfJob(
  { approval }: Pick<ApprovalQuestion, "approval">,
  language: Language,
  { now, isClose }: Pick<QuestionContext, "now" | "isClose">,
): Row[] {
  const rows: Row[] = [
    ...linesOfJob(approval, language).map(([name, text]) => ({ name, text })),
    { name: "ends", text: endText(approval.expires_at_utc, now) },
    ...(isClose ? recordOf(approval) : []),
  ];
  return rows.map((row) => ({ ...row, text: everySign(row.text) }));
}

/** The whole record, for whoever looks closer. */
const recordOf = ({ issuer, ...approval }: ApprovalQuestion["approval"]): Row[] => [
  {
    name: "asked by",
    text: issuer.kind === issuer.id ? issuer.kind : `${issuer.kind} ${issuer.id}`,
  },
  { name: "record", text: JSON.stringify(approval.payload, null, 2) },
  { name: "digest", text: approval.payload_sha256 },
  { name: "rules", text: `version ${approval.policy_version}` },
  { name: "id", text: approval.approval_id },
];

/** A question that lives only in this program, for example one of a hook. What would change in a file is shown below it. */
export function rowsOfAsk(
  question: Question,
  scope: readonly string[],
  language?: Language,
): Row[] {
  const { request, summary, reason, tool } = question;
  const paths = request !== null && "paths" in request ? (request.paths ?? []) : [];
  const command = request !== null && "command" in request ? request.command : undefined;
  const rows: Row[] = [
    { name: "what", text: summary },
    // The whole command, not only the beginning that the summary has.
    ...(command === undefined ? [] : [{ name: "command", text: commandText(command) }]),
    ...(paths.length === 0 ? [] : [{ name: "where", text: paths.join(", ") }]),
    ...(request?.target === undefined ? [] : [{ name: "to", text: request.target }]),
    ...(request === null ? [] : [{ name: "rights", text: request.permission }]),
    ...networkRow({ request }, language).map(([name, text]) => ({ name, text })),
    { name: "run scope", text: scopeText(scope) },
    { name: "why", text: reason },
    { name: "asked by", text: tool },
    { name: "ends", text: "with this run" },
  ];
  return rows.map((row) => ({ ...row, text: everySign(row.text) }));
}

export const scopeText = (scope: readonly string[]): string =>
  scope.map((one) => (one === "." ? "the whole project" : one)).join(", ") || "nothing";

function endText(utc: string, now: number): string {
  const left = Date.parse(utc) - now;
  return left <= 0 ? `${localTime(utc)}, it is over` : `${localTime(utc)}, in ${duration(left)}`;
}
