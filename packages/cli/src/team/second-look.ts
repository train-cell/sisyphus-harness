/**
 * An independent look at the change of a task that has succeeded (plan §8.3). It comes only where the plan asks for it, and only when its flag
 * is on for the model. The checks have decided already, so it changes no outcome: the person reads what it has found.
 */
import {
  criticStep,
  isOn,
  ORCHESTRATION_FLAGS,
  reasonsForCritic,
  verdictIn,
} from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { type Job, newRunId } from "../work/begin.ts";
import { storedFlags } from "../work/flags.ts";
import type { KnownModel } from "../work/provider.ts";
import { type Around, type HandsOptions, KernelHands } from "./hands.ts";
import { changedIn } from "./lead.ts";
import { Rooms } from "./room-for.ts";

export interface SecondLook {
  readonly run_id: string;
  /** Why somebody looked a second time. */
  readonly reasons: readonly string[];
  /** Null when nobody could say it. */
  readonly is_good: boolean | null;
  readonly findings: readonly string[];
  /** Why there is no verdict. */
  readonly problem: string | null;
}

export interface SecondLookOptions {
  readonly around: Around;
  readonly env: HandsOptions["env"];
  readonly system: KernelClient;
  readonly job: Job;
  readonly model: KnownModel;
  readonly receipt: ContractTypes["ResultReceipt"];
  readonly signal: AbortSignal;
}

/** With less time than this left it would only be broken off. */
const SHORTEST_MS = 60_000;

/** Null when nobody has to look. */
export async function secondLook(options: SecondLookOptions): Promise<SecondLook | null> {
  const { around, env, system, job, model, receipt, signal } = options;
  const { run } = job.grant;
  const { contract } = run;
  if (receipt.terminal_state !== "succeeded" || contract.mode === "plan") return null;
  if (!isOn(ORCHESTRATION_FLAGS.critic, model.info.id, await storedFlags(system))) return null;
  const changes = await changedIn(contract);
  if (changes === null || changes.diff === "") return null;
  const { goal, acceptance_checks: checks, caps } = contract;
  const reasons = reasonsForCritic({ goal, files: changes.files, checks });
  if (reasons.length === 0) return null;
  around.note(`somebody else looks at the change, because ${reasons.join(", and ")}`);
  const until =
    caps.max_wall_ms === undefined ? null : Date.parse(run.created_at) + caps.max_wall_ms;
  const run_id = newRunId();
  const without = (problem: string): SecondLook => ({
    ...{ run_id, reasons, is_good: null, findings: [], problem },
  });
  if (until !== null && until - Date.now() < SHORTEST_MS)
    return without("the time of the task is over");
  const hands = new KernelHands({
    ...{ around, env, system, lead: run, worker: model.name, planner: job.planner ?? model.name },
    ...{ until, rooms: new Rooms(system), talk: null },
    // The run that would ask the hooks has ended. The agent may change nothing, and the hooks see each of its calls.
    guard: { start: async (errand) => errand, stop: async () => undefined },
    tell: async () => undefined,
  });
  const listening = { began: async () => undefined, answered: () => undefined };
  try {
    const step = criticStep(contract, changes, reasons);
    const { outcome, why, answer } = await hands.work({ ...step, run_id }, listening, signal);
    if (outcome !== "done")
      return without((why ?? "it did not come to its end").replaceAll("_", " "));
    const verdict = verdictIn(answer);
    if (verdict === null) return without("its answer had no verdict that can be read");
    return { run_id, reasons, is_good: verdict.isGood, findings: verdict.findings, problem: null };
  } catch (error) {
    // The task has its receipt, and nothing that goes wrong here changes it.
    return without(messageOf(error));
  }
}
