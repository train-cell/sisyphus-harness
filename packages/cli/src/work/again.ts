/** What everybody needs who goes on with a run or a conversation that somebody has left: `resume`, and a task that several agents do. */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { KernelClient } from "@harness/protocol";
import { type History, type RunGrant, SessionTrees } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { decisionOn } from "./decision.ts";
import type { Story } from "./story.ts";

type System = Pick<KernelClient, "call">;

/** States of a run that has let go of its worker by itself. In every other one the worker is lost. */
const WAITING = new Set(["waiting_input", "waiting_approval", "paused"]);

/** The entry of its conversation after which a run goes on. A run that has written nothing yet goes on after what was there before it. */
export async function placeAfter(
  system: System,
  { run_id, session_id }: { readonly run_id: string; readonly session_id: string },
  story: Story,
): Promise<string | null> {
  if (story.turns.length > 0 || story.follows !== null) return story.follows?.entry ?? null;
  const { nodes } = await new SessionTrees(system).read(session_id);
  return nodes.findLast((node) => node.run_id !== run_id)?.entry.entry_id ?? null;
}

/** Somebody else may still write in the places of a run: another agent, or the last command of a run that has ended. */
export const WRITE_TAKEN = "ERR_WRITE_TAKEN";
/** The kernel gives a run away five seconds after its worker is gone, and a command that is stopped has a few seconds to end. */
const GONE_MS = 20_000;
const LOOK_EVERY_MS = 500;

/** Asks again while the kernel says that somebody who is gone still holds what is asked for. After that time its refusal is the answer. */
export async function whenGone<T>(
  code: string,
  ask: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const giveUp = Date.now() + GONE_MS;
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (codeOf(error) !== code || Date.now() > giveUp) throw error;
    }
    await sleep(LOOK_EVERY_MS, undefined, { signal });
  }
}

/** Ends early when somebody stops the task. The next run begins then and is cancelled at once, so its record says why. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });

/** Refused with `ERR_WORKER_ALIVE` while somebody works on the run. */
export function takeAgain(
  system: System,
  { run_id, state }: { readonly run_id: string; readonly state: string },
): Promise<RunGrant> {
  const given = { run_id, command_id: randomUUID() };
  return system.call(WAITING.has(state) ? "run.resume" : "run.take_over", given);
}

/**
 * What the lost worker has asked waits for an answer that nobody would hear, and a run with an open question cannot succeed. It is
 * answered with a no, which allows nothing. The run asks again if it still wants the same.
 */
export async function closeQuestions(
  owner: System,
  run_id: string,
  note: (text: string) => void,
): Promise<void> {
  const { approvals } = await owner.call("run.review", { run_id });
  for (const { approval } of approvals.questions) {
    await owner.call("trust.approval_resolve", decisionOn(approval, false));
    note(`an old question is closed with a no: ${approval.summary}`);
  }
}

/** The conversation up to an entry, for the model that goes on with it. */
export async function historyOf(
  system: System,
  sessionId: string,
  after: string | null,
): Promise<History | null> {
  if (after === null) return null;
  const trees = new SessionTrees(system);
  return trees.goTo(await trees.read(sessionId), after);
}
