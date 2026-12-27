/**
 * The assistant's daily briefing (plan §13 function 5, H15; R5). The owner asks for it in the own chat: `/briefing 08:00` or a sentence
 * (`briefing every day at 08:00`, `ενημέρωση κάθε μέρα στις 08:00`), and a yes keeps it, as a reminder is kept. It is a job of cron with a
 * blueprint of its own, so cron keeps the time; this file only reads what the owner asked and says what the briefing shows. What it shows comes
 * only from the kernel and the store, and no model runs: the questions that wait for the owner, the runs that ended or failed since yesterday,
 * the reminders of today, the notes that wait for a yes, and the changes of the digest. A message of the briefing is composed when it is due.
 */
import type { Clock } from "@harness/cron";
import { CronService } from "@harness/cron";
import { type ApprovalQuestion, askedChange, type KernelClient } from "@harness/protocol";
import type { ProjectEntry } from "../core/router.ts";
import type { MemoryPort } from "./memory.ts";
import { localDayOf } from "./morning.ts";
import { type Language, say, type WORDS } from "./words.ts";

/** The most lines of the briefing's own sections. The rest is said as "and N more". */
export const MAX_BRIEFING_LINES = 20;

/** The text of the briefing's blueprint. It is only a name for the job: a message of the briefing is composed when it is due. */
export const BRIEFING_TEXT = "assistant briefing";

/** What the owner asked: a briefing at a time, or none. */
export type BriefingAsk =
  | { readonly kind: "on"; readonly hour: number; readonly minute: number }
  | { readonly kind: "off" };

/** Lower case, without accents and with single spaces, for reading a request whatever its spelling. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * The owner's request for the briefing, or undefined when the text is none of them. A request without a readable time is "unclear" when it is
 * plainly a request (a slash command, or the words "every day"): it is asked again and never guessed. Any other text that begins with one
 * of the words is free text, and the core takes it.
 */
export function briefingAskOf(text: string): BriefingAsk | "unclear" | undefined {
  const spelled = plain(text);
  const value = spelled.replace(/^\//u, "");
  if (
    /^(briefing off|briefing stop|ενημερωση οχι|ενημερωση off|σταματα την ενημερωση)$/u.test(value)
  )
    return { kind: "off" };
  const head = /^(briefing|ενημερωση|ενημερωσε με)(?=\s|$)/u.exec(value);
  if (head === null) return undefined;
  const rest = value
    .slice(head[0].length)
    .trim()
    .replace(/^(every day|καθε μερα)\s*/u, "")
    .replace(/^(at|στις)\s*/u, "");
  const time = /^(\d{1,2})(?::(\d{2}))?$/u.exec(rest);
  if (time === null)
    return spelled.startsWith("/") || /(every day|καθε μερα)/u.test(value) ? "unclear" : undefined;
  const hour = Number(time[1]);
  const minute = Number(time[2] ?? "0");
  if (hour > 23 || minute > 59) return "unclear";
  return { kind: "on", hour, minute };
}

/** The time of a briefing as the owner reads it: `08:00`. */
export const timeOf = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** The cron expression of a briefing at a time, every day. */
export const expressionOf = (hour: number, minute: number): string => `${minute} ${hour} * * *`;

export interface BriefingOptions {
  readonly kernel: KernelClient;
  readonly clock: Clock;
  /** The time zone of the owner, by its name, such as Europe/Athens. */
  readonly zone: string;
  /** The job IDs of the reminders that the owner saved: only these count as the owner's reminders. */
  readonly savedReminders: readonly string[];
  readonly language: Language;
  readonly memory?: MemoryPort;
  readonly projects?: () => Promise<readonly ProjectEntry[]>;
}

/** Whose runs the owner hears of: the owner's own and those of the clock. Trials and checks that the program makes for itself are not told. */
const ORIGINS = ["user", "cron_run"] as const;
/** The most runs that the kernel gives in one list. */
const MOST_RUNS = 500;

/** What a question is about, for each kind that the kernel has (`ApprovalKind`). A newer one is not told by its name. */
const QUESTIONS: Readonly<Record<string, keyof typeof WORDS.en>> = {
  tool_exec: "question_step",
  worktree_merge: "question_merge",
  external_action: "question_outside",
  screenshot: "question_screenshot",
};

/** A change of the harness has the kind of a merge, and only its scope says what it is. */
const aboutOf = (approval: ApprovalQuestion["approval"]): keyof typeof WORDS.en =>
  askedChange(approval) !== null
    ? "question_change"
    : (QUESTIONS[approval.kind] ?? "question_other");

/**
 * The lines of the briefing, in the owner's language, as the kernel and the store say them now: one line for each question that waits, one
 * for the runs that ended since yesterday, one for each reminder of today, and one for the notes that wait. Only the kind of a question is
 * named, and a run only by its count: no goal, no question text and no summary is written in the briefing. More than
 * `MAX_BRIEFING_LINES` lines are cut, and the cut is said as "and N more".
 */
export async function briefingLines(options: BriefingOptions): Promise<string[]> {
  const { kernel, clock, zone, language, memory } = options;
  const now = clock.now().getTime();
  const today = localDayOf(now, zone);
  const since = now - 24 * 3_600_000;
  const lines: string[] = [];

  const open = await kernel.call("trust.approval_list", {});
  if (open.questions.length === 0) lines.push(say("briefing_questions_none", language));
  for (const question of open.questions)
    lines.push(
      say("briefing_question", language, { kind: say(aboutOf(question.approval), language) }),
    );

  let ended = 0;
  let failed = 0;
  let isAll = true;
  for (const origin_id of ORIGINS) {
    const { runs } = await kernel.call("run.list", { origin_id, open: false, limit: MOST_RUNS });
    const recent = runs.filter((run) => Date.parse(run.updated_at) >= since);
    ended += recent.length;
    failed += recent.filter((run) => run.state !== "succeeded").length;
    // The list begins with the newest run. A full one that does not reach back over the day has left out some of the day.
    const oldest = runs.at(-1);
    if (runs.length === MOST_RUNS && oldest !== undefined && Date.parse(oldest.created_at) >= since)
      isAll = false;
  }
  lines.push(
    ended === 0
      ? say("briefing_runs_none", language)
      : say(isAll ? "briefing_runs" : "briefing_runs_least", language, {
          ended: String(ended),
          failed: String(failed),
        }),
  );

  const service = new CronService({ call: kernel.call.bind(kernel), clock });
  const saved = new Set(options.savedReminders);
  const todays = (await service.list()).filter(
    (job) => saved.has(job.job_id) && job.next?.startsWith(today) === true,
  );
  if (todays.length === 0) lines.push(say("briefing_reminders_none", language));
  for (const job of todays)
    lines.push(
      say("briefing_reminder", language, { time: (job.next ?? "").slice(11), name: job.name }),
    );

  if (memory === undefined) {
    lines.push(say("briefing_notes_off", language));
  } else {
    let waiting = 0;
    for (const project of (await options.projects?.()) ?? [])
      waiting += (await memory.waiting(project.project_id)).length;
    lines.push(
      waiting === 0
        ? say("briefing_notes_none", language)
        : say("briefing_notes", language, { count: String(waiting) }),
    );
  }

  if (lines.length <= MAX_BRIEFING_LINES) return lines;
  const rest = lines.length - MAX_BRIEFING_LINES;
  return [
    ...lines.slice(0, MAX_BRIEFING_LINES),
    say("briefing_more", language, { count: String(rest) }),
  ];
}
