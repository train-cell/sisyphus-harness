/** What everybody needs who goes on with a run or a conversation that somebody has left: `resume`, and a task that several agents do. */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContextMessage, newTaskNote, readStateMessage, rulesIn } from "@harness/context";
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  type History,
  type RunGrant,
  type SessionTree,
  SessionTrees,
  type TaskContract,
} from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { Refused } from "../errors.ts";
import { shortId } from "../runs.ts";
import type { Job } from "./begin.ts";
import { stateOfTask } from "./context.ts";
import { type Story, setupOfRun } from "./story.ts";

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
/** So long a person waits who goes on with a run: its program may have been killed a moment ago, or somebody may really work on it. */
export const JUST_LEFT_MS = 7_000;

/**
 * Asks again while the kernel gives one of these codes: somebody who is gone still holds what is asked for. After that time its refusal is the
 * answer. The time is not that of the clock on the wall, which can be set back or forward meanwhile.
 */
export async function whenGone<T>(
  codes: string | readonly string[],
  ask: () => Promise<T>,
  signal: AbortSignal,
  longestMs = GONE_MS,
): Promise<T> {
  const began = performance.now();
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      const passes = [codes].flat().includes(codeOf(error));
      if (!passes || performance.now() - began > longestMs) throw error;
    }
    await sleep(LOOK_EVERY_MS, undefined, { signal });
  }
}

/** Ends early when somebody stops the task. The next run begins then and is cancelled at once, so its record says why. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });

/**
 * Refused with `ERR_WORKER_ALIVE` while somebody works on the run. What the lost worker has asked waits for an answer that nobody would hear, so the
 * kernel closes it: for the run that is a no, but not one of the person. The run asks again if it still wants the same.
 */
export async function takeAgain(
  system: System,
  { run_id, state }: { readonly run_id: string; readonly state: string },
  note: (text: string) => void,
): Promise<RunGrant> {
  const { approvals } = await system.call("run.review", { run_id });
  const given = { run_id, command_id: randomUUID() };
  const grant = await system.call(WAITING.has(state) ? "run.resume" : "run.take_over", given);
  for (const { approval } of approvals.questions)
    note(`an old question is closed with a no: ${approval.summary}`);
  return grant;
}

/**
 * Why a run that somebody has gone on with could not end. `takeAgain` closes its old questions. One whose seal this kernel did not make can be
 * neither closed nor answered, and no run succeeds while it waits. "Somebody must approve" would send the person to a question that nobody can show.
 */
export async function whyOpen(
  system: System,
  { run_id, session_id }: { readonly run_id: string; readonly session_id: string },
  error: unknown,
): Promise<unknown> {
  if (codeOf(error) !== "ERR_APPROVAL_REQUIRED") return error;
  const { tampered } = await system.call("trust.approval_list", {});
  if (tampered.length === 0) return error;
  return new Refused(
    "ERR_APPROVAL_REQUIRED",
    `the run has done its work, and what it did stays, but it cannot end as done: an old question waits, and this kernel cannot read it any more. That is so when the key of the harness has gone from the keychain, or when its folder comes from another computer. End the run: ${BRAND.command} cancel ${shortId({ run_id })}. Then go on in its conversation: ${BRAND.command} run --session ${session_id} "…"`,
  );
}

/**
 * Where the next task goes on. The words of `takenBack` stand in the line of the person again, so the next task does not follow them, as long as
 * nothing has come after them. The record keeps them, as a branch.
 */
export function endOf(
  { last, nodes }: SessionTree,
  takenBack: string | null,
): Pick<Job, "after" | "isAnew"> {
  if (last === null || takenBack === null || last.run_id !== takenBack)
    return { after: last?.entry.entry_id ?? null };
  const after = nodes.find(({ run_id }) => run_id === takenBack)?.entry.parent_entry_id ?? null;
  return after === null ? { after, isAnew: true } : { after };
}

/**
 * The conversation as the run before this place had it, when a summary stands at its beginning and `context.kept_summary` is on. The next task goes
 * on with that: nothing is summarized a second time, and what the provider has read stays read. Null: every message comes again. That is so for
 * another model, which may read more at once, for a fork, and for a task that goes on from an earlier place.
 */
async function stillShort(
  system: System,
  tree: SessionTree,
  { after, model, contract }: { after: string; model: string; contract: TaskContract },
): Promise<History | null> {
  // Without a handoff nobody has shortened it, and nothing more has to be read.
  const run_id = tree.path(after).findLast((node) => node.run_id !== null)?.run_id ?? null;
  const wish = { session_id: tree.sessionId };
  if (run_id === null || (await system.call("ledger.get_latest_handoff", wish)) === null)
    return null;
  if ((await setupOfRun(system, run_id))?.model !== model) return null;
  const sent = await new SessionTrees(system).asSent(tree, after);
  const messages = sent?.messages.filter(({ role }) => role !== "system") ?? [];
  const read = messages as unknown as readonly ContextMessage[];
  if (sent === null || readStateMessage(read[0]) === null) return null;
  const state = stateOfTask(contract);
  // A rule that woke up holds for the whole session, and stands in the state as the limits of the task do.
  const active_constraints = [
    ...state.active_constraints,
    ...rulesIn(read).map(({ line }) => line),
  ];
  const note = newTaskNote(read, { ...state, active_constraints }, Date.now());
  return { ...sent, messages: [...messages, note as unknown as (typeof messages)[number]] };
}

/** The conversation up to an entry, for the model that goes on with it in this run. A shortened one stays short for the model `shortFor`. */
export async function historyOf(
  system: System,
  {
    run_id,
    session_id,
    contract,
  }: { readonly run_id: string; readonly session_id: string; readonly contract: TaskContract },
  {
    after,
    isAnew = false,
    shortFor: model,
  }: Pick<Job, "after" | "isAnew"> & { readonly shortFor?: string },
): Promise<History | null> {
  if (after === null && !isAnew) return null;
  const trees = new SessionTrees(system);
  const tree = await trees.read(session_id);
  const history: History =
    after === null
      ? { entry: null, turn: lastTurn(tree), messages: [] }
      : ((model === undefined
          ? null
          : await stillShort(system, tree, { after, model, contract })) ??
        (await trees.goTo(tree, after)));
  // A request that was never answered has left no entry of its turn, but its context is kept under the number of it.
  const { last } = tree;
  if (last === null || last.run_id === run_id || last.entry.role === "assistant") return history;
  const next = history.turn + 1;
  const isTaken = await system
    .call("ledger.get_turn_snapshots", { session_id, turn_index: next })
    .then(() => true)
    .catch((error: unknown) => {
      if (codeOf(error) === "ERR_NOT_FOUND") return false;
      throw error;
    });
  return isTaken ? { ...history, turn: next } : history;
}

const lastTurn = ({ nodes }: SessionTree): number =>
  nodes.reduce((last, { entry }) => Math.max(last, entry.turn_index), 0);
