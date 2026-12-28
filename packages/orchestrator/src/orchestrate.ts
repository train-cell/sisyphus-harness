/** Leads a task in the way that was chosen, from its first event to its receipt (plan §8.3). */
import {
  type CheckRunner,
  type LeadDeps,
  type Leading,
  leadTask,
  type RunResult,
  type TaskContract,
} from "@harness/runtime";
import { Board } from "./board/board.ts";
import type { NewCard } from "./board/card.ts";
import type { Hands } from "./crew/hands.ts";
import { OrchestratorError } from "./errors.ts";
import type { RunCommand } from "./lead/judge.ts";
import { parallel } from "./modes/parallel.ts";
import { planned } from "./modes/planned.ts";
import { scripted } from "./modes/scripted.ts";
import type { Changes } from "./stage/changes.ts";
import type { JoinJournal } from "./stage/journal.ts";
import type { Stage } from "./stage/stage.ts";
import type { WayChoice } from "./way.ts";

/** What the person wants beside the goal. It is in the record, so whoever goes on with the task needs nobody to say it again. */
export type Plan =
  | { readonly way: "planned" }
  /** Without parts a planner has to find them. */
  | { readonly way: "parallel"; readonly parts: readonly NewCard[] | null }
  | { readonly way: "scripted"; readonly script: string };

export interface Orchestration extends Omit<LeadDeps, "checks" | "isInCopy"> {
  readonly contract: TaskContract;
  /** The checks of the contract. */
  readonly checks: CheckRunner;
  /** One command as a check, under the rights of the run that leads the task. */
  readonly command: RunCommand;
  /** Somebody who begins the runs below this one. No run may work longer than until the time that it gets. */
  readonly hands: (at: Pick<Leading, "until" | "events" | "append">) => Hands;
  /** Where the parts come together. The project of the contract is its folder. A task without parts has none. */
  readonly stage: Stage | null;
  /** Writes the joins of the parts into the record of the task, so that a rewind can take them back. */
  readonly journal?: JoinJournal;
  readonly changes: () => Promise<Changes | null>;
  readonly width: number;
  readonly note: (text: string) => void;
}

const PHASE = "plan_of_work";

/** `given` is null when somebody goes on with a task that another worker has left. */
export function orchestrate(
  given: { readonly plan: Plan; readonly choice: WayChoice } | null,
  { hands: handsFor, ...rest }: Orchestration,
): Promise<Omit<RunResult, "flagsFired" | "nearLimits">> {
  const { contract, stage } = rest;
  return leadTask(contract, { ...rest, isInCopy: stage !== null }, async (at) => {
    const options = { ...rest, hands: handsFor(at) };
    const plan = (await recordedPlan(at)) ?? given?.plan;
    if (plan === undefined)
      throw new OrchestratorError(
        "ERR_BOARD",
        "the record does not say how this task is worked on",
      );
    const board = new Board(at.append, at.events);
    if (given !== null && board.state.way === null) {
      // First the plan: a record that has a way has everything that belongs to it.
      const message = { content: JSON.stringify(given.plan) };
      await at.append({ type: "status", payload: { phase: PHASE, way: plan.way }, message });
      await board.write({ change: "way", ...given.choice });
    }
    if (plan.way === "planned") return planned(at, board, options);
    if (stage === null)
      throw new OrchestratorError("ERR_STAGE", "parts of a task need a project with git");
    return plan.way === "parallel"
      ? parallel(at, board, { ...options, stage, parts: plan.parts })
      : scripted(at, board, { ...options, stage, script: plan.script });
  });
}

async function recordedPlan({ events, read }: Leading): Promise<Plan | null> {
  for (const { payload } of events) {
    const { phase, message } = payload as { phase?: unknown; message?: readonly string[] };
    if (phase === PHASE && message !== undefined) return JSON.parse(await read(message)) as Plan;
  }
  return null;
}
