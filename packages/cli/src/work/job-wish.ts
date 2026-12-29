/**
 * The desk behind the tool `schedule` (plan §7.2, H9): it turns the wish of a model into a whole job and asks the owner about it through the
 * kernel. Everything that the model did not say is taken from its own run, so the job has the same project, the same model and never more
 * rights or money. The kernel checks that again.
 */
import {
  BLUEPRINT_FORMAT,
  type Blueprint,
  CronError,
  CronService,
  localText,
  SystemClock,
  Zone,
} from "@harness/cron";
import { BRAND, type KernelClient, KernelError } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { type JobAsked, type JobWanted, type ScheduleDesk, ToolError } from "@harness/tools";
import { BUDGETS } from "./budget.ts";
import { checksFor, forGoal } from "./checks.ts";
import { classesFor } from "./contract.ts";
import { testsFor } from "./folder-gate.ts";
import { profileOf } from "./job-model.ts";

/** The channel that sends the alerts of the owner (`ALERT_TARGET` of the plugin, which may be missing, so its name is written here). */
export const ALERTS = "alert-whatsapp";
/** As long as a job of `cron task`, with time for a question that waits. */
const DEADLINE_MINUTES = 120;

export interface WishingRun {
  readonly appHome: string;
  readonly system: Pick<KernelClient, "call">;
  readonly run: {
    readonly run_id: string;
    readonly lease_epoch: number;
    readonly contract: TaskContract;
  };
  /** `provider/model` of this run. The job keeps it. */
  readonly model: string;
  /** Whether the owner has a channel that is on. Without one the words of a job stand only in its history. */
  readonly hasChannel: boolean;
  /** One line for the person who sits here, also when the model says nothing about it. */
  readonly note: (text: string) => void;
}

export function scheduleDesk(wishing: WishingRun): ScheduleDesk {
  const { system, appHome, run, model, hasChannel, note } = wishing;
  const calendar = new CronService({
    call: (method, params) => system.call(method, params),
    clock: new SystemClock(),
  });
  return {
    async propose(wanted) {
      try {
        const { repo_root } = await system.call("ledger.session_get", {
          session_id: run.contract.session_id,
        });
        const zone = new Zone(Intl.DateTimeFormat().resolvedOptions().timeZone);
        const proposal = calendar.propose({
          name: wanted.name,
          text: wanted.when,
          timezone: zone.name,
          does: await workOf(wanted, run.contract, {
            ...{ model, appHome },
            root: repo_root ?? run.contract.project.root,
          }),
          delivery_channel: hasChannel ? ALERTS : null,
        });
        const { approval, short_code } = await calendar.ask(proposal, run);
        note(
          `a job waits for your yes: ${wanted.name}, ${proposal.schedule}. Answer with ${BRAND.command} approve ${short_code}`,
        );
        return {
          code: short_code,
          schedule: proposal.schedule,
          next: proposal.next,
          notes: [
            ...proposal.notes,
            ...(hasChannel
              ? []
              : ["No channel is on, so its words will stand only in the history of the job."]),
          ],
          until: localText(Date.parse(approval.expires_at_utc), zone),
        } satisfies JobAsked;
      } catch (error) {
        throw asToolError(error);
      }
    },
  };
}

/** Another reading of the same wish may help the model, so the reason is told. Nothing has happened in any of these cases. */
function asToolError(error: unknown): unknown {
  if (error instanceof CronError)
    return new ToolError("ERR_TOOL_ARGUMENTS", `schedule: ${error.message}`, "none");
  if (error instanceof KernelError && error.outcome === "answered")
    return new ToolError(error.code, `schedule: ${error.message}`, "none");
  return error;
}

async function workOf(
  { kind, text }: JobWanted,
  contract: TaskContract,
  { root, model, appHome }: Pick<WishingRun, "model" | "appHome"> & { readonly root: string },
): Promise<Blueprint> {
  const format = BLUEPRINT_FORMAT;
  if (kind === "remind") return { format, kind, text };
  const mode = kind === "look" ? "plan" : "worktree";
  if (mode === "worktree" && contract.base_revision === null)
    throw new ToolError(
      "ERR_TOOL_ARGUMENTS",
      "schedule: a job that changes files works in a copy of the last commit, and this project has none. Use look",
      "none",
    );
  const { caps, privacy, project, tool_classes, editable_scope } = contract;
  const least = (own: number | undefined, usual: number) => Math.min(own ?? usual, usual);
  return {
    ...{ format, kind: "task", goal: text, mode, privacy, model_profile: profileOf(model) },
    project: { ...project, root },
    editable_scope: mode === "plan" ? [] : [...editable_scope],
    tool_classes: classesFor(mode, {}).filter((one) => tool_classes.includes(one)),
    caps: {
      max_tokens: least(caps.max_tokens, BUDGETS.balanced.max_tokens),
      max_turns: least(caps.max_turns, BUDGETS.balanced.max_turns),
      max_wall_ms: least(caps.max_wall_ms, BUDGETS.balanced.max_wall_ms),
      max_cost_usd: least(caps.max_cost_usd, BUDGETS.balanced.max_cost_usd),
    },
    acceptance_checks: forGoal(checksFor(mode, [], await testsFor(appHome, root)), mode, text),
    deadline_minutes: DEADLINE_MINUTES,
  };
}
