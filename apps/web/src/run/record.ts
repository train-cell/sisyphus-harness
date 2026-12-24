/** What the sealed record of a question says that a yes would do. The kernel builds the same record again before it acts. */
import type { Question } from "@harness/bff/wire";

type Values = Readonly<Record<string, unknown>>;

const requestOf = ({ payload }: Pick<Question, "payload">) => (payload.request ?? {}) as Values;

/** The whole command, not only the beginning that the summary has. */
export function commandOf(question: Question): string | null {
  const command = requestOf(question).command as
    | { argv?: readonly string[]; shell?: string }
    | undefined;
  if (command === undefined) return null;
  if (command.shell !== undefined) return command.shell;
  // With quotes, so that a space inside of a word is not read as the end of it.
  return (command.argv ?? [])
    .map((word) => (/^[\p{L}\p{N}_./:=@%+,-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

/** Where it happens. The target is only the project, and a command can ask for another folder, whose name counts from there. */
export function folderOf(question: Pick<Question, "payload" | "target">): string {
  const { folder } = requestOf(question);
  if (typeof folder !== "string" || folder === ".") return question.target;
  return folder.startsWith("/") ? folder : `${question.target}/${folder}`;
}

/** What the person has opened for commands. The yes is for a command with exactly this. */
export function openedOf({ payload }: Question): string[] {
  const { tools, path } = (payload.sandbox ?? {}) as Values;
  return [
    ...new Set([tools, path].flatMap((list) => (Array.isArray(list) ? list.map(String) : []))),
  ];
}

/** What the run may change. `.` is the whole project. */
export function scopeOf({ payload }: Question): string[] {
  return Array.isArray(payload.editable_scope) ? payload.editable_scope.map(String) : [];
}

export const exactOf = ({
  approval_id,
  payload_sha256,
  policy_version,
  base_revision,
  payload,
}: Question) => ({
  approval_id,
  payload_sha256,
  policy_version,
  base_revision,
  payload,
});
