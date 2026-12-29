/**
 * The questions about the files of one call (D240). All files that it writes are one question, because the person decides about one change, and all
 * that it reads are another one. The kernel keeps them, and each yes is used right before the tool acts.
 */
import type { FilesChange, FileToChange } from "@harness/protocol";
import type { ActionRequest } from "../tool.ts";
import type { PermissionAnswer, Question } from "./approver.ts";
import type { Asked } from "./ask.ts";

/** One question, and what the kernel hears of it. */
export interface AskedOnce {
  readonly request: ActionRequest | null;
  readonly answer: PermissionAnswer | null;
  readonly files?: Question["files"];
}

/** A yes to files that nobody has used yet. */
export interface FilesYes {
  readonly request: ActionRequest;
  readonly change: FilesChange | undefined;
  readonly approvalId: string;
}

type Files = "fs_read" | "fs_write";
const FILES: readonly string[] = ["fs_read", "fs_write"] satisfies readonly Files[];

/**
 * The open requests of a call as questions. `asks` is all that the call asks: the person who allows a change sees every file of it, also one that a
 * rule allows. `told` says what each file becomes. Without it the kernel cannot keep a question about writing, and it stays in this program.
 */
export function questionsOf(
  tool: string,
  asks: readonly ActionRequest[],
  open: readonly Asked[],
  told: (() => ReadonlyMap<string, FileToChange>) | undefined,
): AskedOnce[] {
  const questions: AskedOnce[] = [];
  const isAsked = new Set<string>();
  const written = pathsOf(asks.filter(({ permission }) => permission === "fs_write"));
  const change = written.length === 0 ? undefined : changeOf(tool, written, told?.());
  for (const one of open) {
    const { request, answer } = one;
    if (request === null) {
      // Only a hook asks. The person sees all the same what would change.
      questions.push(change === undefined ? one : { ...one, files: { paths: written, change } });
      continue;
    }
    if (answer === null || !FILES.includes(request.permission)) {
      questions.push(one);
      continue;
    }
    const { permission } = request;
    if (isAsked.has(permission)) continue;
    const same = open.filter((other) => other.request?.permission === permission);
    const isWrite = permission === "fs_write";
    const paths = isWrite ? written : pathsOf(same.map((other) => other.request));
    if (paths.length === 0 || (isWrite && change === undefined)) {
      questions.push(one);
      continue;
    }
    isAsked.add(permission);
    questions.push({
      request: { ...request, paths },
      answer: strictest(answer, same),
      files: { paths, ...(isWrite && change !== undefined ? { change } : {}) },
    });
  }
  return questions;
}

const pathsOf = (requests: readonly (ActionRequest | null)[]): string[] => [
  ...new Set(requests.flatMap((request) => request?.paths ?? [])),
];

function changeOf(
  tool: string,
  paths: readonly string[],
  told: ReadonlyMap<string, FileToChange> | undefined,
): FilesChange | undefined {
  const files = paths.map((path) => told?.get(path));
  return files.every((file) => file !== undefined) ? { tool, files } : undefined;
}

/** One answer of the rules for several files: what only a person may allow counts for all of them, and every reason is said once. */
function strictest(first: PermissionAnswer, all: readonly Asked[]): PermissionAnswer {
  const answers = all.flatMap(({ answer }) => (answer === null ? [] : [answer]));
  const reasons = [...new Set(answers.map(({ reason }) => reason))];
  const person = answers.find(({ answered_by }) => answered_by === "person");
  const ring = answers.find((answer) => answer.ring !== null)?.ring ?? null;
  return { ...(person ?? first), ring, reason: reasons.join("; ") };
}

/** The same files without what comes into them: the kernel has seen that when it asked. */
export const digestsOf = ({ tool, files }: FilesChange): FilesChange => ({
  tool,
  files: files.map(({ before_sha256, after_sha256 }) => ({ before_sha256, after_sha256 })),
});
