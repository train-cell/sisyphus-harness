/**
 * The question about a job that a run proposes (plan H9), as the person reads it: what it does, where, when it comes and what it may do. The
 * kernel has sealed the whole job into the question, so every line is about exactly what the yes registers.
 */
import { type Blueprint, CronError, parseBlueprint, proposalOf, rightsText } from "@harness/cron";
import type { ApprovalQuestion, ContractTypes } from "@harness/protocol";
import { taskWordsOf } from "../work/job-words.ts";
import type { Look } from "./look.ts";

/** The first scope of such a question (`JOB` in the kernel). */
const SCOPE = "cron_proposal";
type Job = Pick<
  ContractTypes["CronJob"],
  "name" | "trigger" | "timezone" | "permissions" | "missed_run_policy"
> &
  Partial<Pick<ContractTypes["CronJob"], "delivery_channel" | "quiet_hours">>;
type Line = readonly [name: string, text: string];

/** The name of the job that a question is about, or null for any other question. */
export function proposedJob({ approval }: Pick<ApprovalQuestion, "approval">): string | null {
  const { job } = approval.payload as { readonly job?: Pick<Job, "name"> };
  return approval.scopes[0] === SCOPE && typeof job?.name === "string" ? job.name : null;
}

export function linesOfJob(approval: ApprovalQuestion["approval"], look: Look): Line[] {
  const payload = approval.payload as unknown as {
    readonly run_id: string;
    readonly job: Job;
    readonly does: unknown;
  };
  const { job } = payload;
  const language = look.language ?? "en";
  const words = taskWordsOf(language);
  let does: Blueprint;
  try {
    does = parseBlueprint(payload.does);
  } catch (error) {
    if (!(error instanceof CronError)) throw error;
    // The list of questions still shows it, and what is wrong with it is what the person needs for a no.
    return [
      ["what", approval.summary],
      ["problem", error.message],
    ];
  }
  return [
    ["what", approval.summary],
    ...workLines(does, look),
    ...momentLines(job, does, look),
    ["zone", job.timezone],
    ["asked by", `run ${payload.run_id}`],
    ["goes to", job.delivery_channel ?? words.noChannel],
    ["rights", rightsText(job.permissions, language)],
  ];
}

function workLines(does: Blueprint, look: Look): Line[] {
  if (does.kind === "remind") return [["sends", does.text]];
  const words = taskWordsOf(look.language ?? "en");
  const { caps, deadline_minutes } = does;
  const most = [
    `${(caps.max_tokens ?? 0).toLocaleString("en-US")} tokens`,
    `$${(caps.max_cost_usd ?? 0).toFixed(2)}`,
    words.minutes(deadline_minutes),
  ];
  return [
    ["task", does.goal],
    ["where", does.project.root],
    ["it", words.mode[does.mode]],
    ["at most", most.join(", ")],
    ...(does.privacy.local_only ? [] : [["data", words.leaves] as const]),
  ];
}

/** Counted now, and by the same calendar that will start it. A timer whose time has gone by has none. */
function momentLines(job: Job, does: Blueprint, look: Look): Line[] {
  const words = taskWordsOf(look.language ?? "en");
  try {
    const { name, trigger, timezone, permissions } = job;
    const quiet_hours = job.quiet_hours ?? null;
    const shown = proposalOf(
      { name, trigger, timezone, permissions, quiet_hours, does },
      Date.now(),
    );
    return [
      ["when", shown.schedule],
      ["next", shown.next.length === 0 ? words.noNext : shown.next.join(" · ")],
      ...shown.notes.map((note): Line => ["", note]),
    ];
  } catch (error) {
    if (!(error instanceof CronError)) throw error;
    return [["next", error.message]];
  }
}
