/**
 * An independent look at the change of a task that has succeeded (plan §8.3). It comes only where the plan asks for it, and only when its flag
 * is on for the model or the person wants the task to be thorough (§8.2). The checks have decided already, so it changes no outcome: the person reads what it has found.
 */
import {
  criticStep,
  isOn,
  ORCHESTRATION_FLAGS,
  reasonsForCritic,
  verdictIn,
} from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { EFFORTS } from "@harness/router";
import { messageOf } from "../cause.ts";
import { wishOf } from "../runs.ts";
import { giveUp, type Job, newRunId } from "../work/begin.ts";
import { changedIn } from "../work/changed.ts";
import { flagsFor } from "../work/flags.ts";
import type { KnownModel } from "../work/provider.ts";
import type { Around, HandsOptions } from "./hands.ts";
import { endOf, oneLook } from "./one-look.ts";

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
  const isWanted = EFFORTS[job.preference ?? "balanced"].review;
  if (!isWanted && !isOn(ORCHESTRATION_FLAGS.critic, model.info.id, await flagsFor(system, job)))
    return null;
  const changes = await changedIn(system, contract);
  if (changes === null) return null;
  const { acceptance_checks: checks, project } = contract;
  const goal = await wishOf(system, run.run_id);
  const reasons = [
    ...(isWanted && changes.files.length > 0 ? ["you want this one to be thorough"] : []),
    ...reasonsForCritic({ goal, files: changes.files, checks }),
  ];
  if (reasons.length === 0) return null;
  around.note(`somebody else looks at the change, because ${reasons.join(", and ")}`);
  const until = endOf(run);
  const run_id = newRunId();
  const without = (problem: string): SecondLook => ({
    ...{ run_id, reasons, is_good: null, findings: [], problem },
  });
  if (until !== null && until - Date.now() < SHORTEST_MS)
    return without("the time of the task is over");
  const planner = job.planner ?? model.name;
  try {
    const { outcome, why, answer } = await oneLook(
      { around, env, system, lead: run, worker: model.name, planner },
      criticStep({ goal, project }, changes, reasons),
      signal,
      run_id,
    );
    if (outcome !== "done")
      return without((why ?? "it did not come to its end").replaceAll("_", " "));
    const verdict = verdictIn(answer);
    if (verdict === null) return without("its answer had no verdict that can be read");
    return { run_id, reasons, is_good: verdict.isGood, findings: verdict.findings, problem: null };
  } catch (error) {
    // The task has its receipt, and nothing that goes wrong here changes it. The task has ended, so it ends no look with it, and one that
    // stays open would keep every rewind of the project away.
    await giveUp(system, run_id);
    return without(messageOf(error));
  }
}
