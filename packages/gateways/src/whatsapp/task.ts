/**
 * A task from the phone (plan §13, function 1, R1). The phone names a project, or the only project answers, and then the words of the task.
 * A run begins for it in an isolated copy of the project. What comes back is what the phone reads: the summary, the test counts, a readable
 * part of the diff, the branch with the work and a local reference for the review. The run itself is made by the CLI, behind `TaskPort`.
 */
import type { AnswerRequest } from "../core/gateway.ts";
import { forPhone } from "./marks.ts";
import { type Language, languageOf, say, type WORDS } from "./words.ts";

export interface PhoneTask {
  readonly project_id: string;
  /** The words of the person, as they wrote them or as they were heard. */
  readonly goal: string;
  /** The key of the message: the same for each attempt at it, so that the run which it began is found again and not begun twice. */
  readonly key: string;
  /** The conversation of this chat about this project: the next task goes on with it. */
  readonly session_id: string;
}

export interface TaskDone {
  /**
   * How the run ended, as the kernel says it: `succeeded`, `failed`, `cancelled`, `budget_exhausted`. And `undone` when nothing has failed and
   * nothing was done, because a question had no answer.
   */
  readonly state: string;
  /** The last words of the model. Empty when it said nothing. */
  readonly summary: string;
  /** The checks of the run, or null when there were none to count. */
  readonly checks: {
    readonly passed: number;
    readonly failed: number;
    readonly missing: number;
  } | null;
  /** The isolated branch with the work, or null when no copy of the project was made. */
  readonly branch: {
    readonly name: string;
    readonly files: number;
    readonly added: number;
    readonly removed: number;
  } | null;
  /** A readable part of the diff, cut by the port. Empty when there is no diff. */
  readonly diff: string;
  /** A local reference for the review: a command that shows the run on this computer. */
  readonly reference: string;
}

/** Begins the task for the phone and returns what came of it. It throws when no run can begin: the message says why. */
export interface TaskPort {
  readonly run: (task: PhoneTask) => Promise<TaskDone>;
}

/** The answer of the core to a request that names a project: the task runs, and the answer is what came of it. */
export function answerWithTask(port: TaskPort): (request: AnswerRequest) => Promise<string> {
  return async (request) => {
    const language = languageOf(request.text);
    // A forwarded text is another person's words: it is data, and never an order. It begins no run; the chat asks what to do with it.
    if (request.forwarded) return say("task_forwarded", language);
    const done = await port.run({
      project_id: request.project_id,
      goal: request.text,
      key: request.key,
      session_id: request.session_id,
    });
    return taskText(done, language);
  };
}

/** Why a task did not finish, for each end that the kernel has. A newer one is not told by its name. */
function whyOf(state: string): keyof typeof WORDS.en {
  if (state === "failed") return "task_why_failed";
  if (state === "cancelled") return "task_why_cancelled";
  if (state === "undone") return "task_why_undone";
  return state === "budget_exhausted" ? "task_why_budget" : "task_why_other";
}

/** The reply for the phone. Each line is one sentence from the words table, so both languages read the same way. */
export function taskText(done: TaskDone, language: Language): string {
  // A run that no worker has taken has no work to tell yet: the chat is told that, and that the same message finds the run again.
  if (done.state === "not_begun") return say("task_not_begun", language);
  // Most of what a chat asks is a question. Its answer names no branch and counts no check when nothing was changed.
  const isSame = done.state === "succeeded" && done.branch?.files === 0;
  const lines: string[] = [
    isSame
      ? say("task_done_same", language)
      : done.state === "succeeded"
        ? // Without a copy of the project there is no branch to name, and the line about it below says that nothing is changed.
          say(done.branch === null ? "task_done_plain" : "task_done", language)
        : say("task_stopped", language, { why: say(whyOf(done.state), language) }),
  ];
  if (done.summary !== "") lines.push(forPhone(done.summary));
  if (done.checks !== null)
    lines.push(
      say("task_checks", language, {
        passed: String(done.checks.passed),
        failed: String(done.checks.failed),
        missing: String(done.checks.missing),
      }),
    );
  else if (!isSame) lines.push(say("task_no_checks", language));
  if (done.branch === null) lines.push(say("task_no_branch", language));
  else if (!isSame)
    lines.push(
      say("task_branch", language, {
        branch: done.branch.name,
        files: String(done.branch.files),
        added: String(done.branch.added),
        removed: String(done.branch.removed),
      }),
    );
  if (done.diff !== "") lines.push(say("task_diff", language), `\`\`\`\n${done.diff}\n\`\`\``);
  lines.push(say("task_review", language, { reference: done.reference }));
  return lines.join("\n");
}
