/** What the runs of a conversation may change. */
import type { KernelClient, MethodResults } from "@harness/protocol";
import { SessionTrees, type TaskContract } from "@harness/runtime";
import { isRewind } from "../runs.ts";

/**
 * A plan may change nothing, so it says nothing about the run after it, and neither does a rewind. Then it is the run before the plan that says it, also in the
 * conversation from which this one was forked. `contract` is the last run that the conversation has.
 */
export async function scopeOf(
  system: KernelClient,
  sessionId: string,
  contract: TaskContract,
): Promise<readonly string[]> {
  if (contract.mode !== "plan") return contract.editable_scope;
  /** The runs that a fork has taken along. Null: all of them. */
  let taken: ReadonlySet<string | null> | null = null;
  for (let session_id: string | null = sessionId; session_id !== null; ) {
    const { runs } = await system.call("run.list", { session_id, limit: 500 });
    const changing = runs.find(
      (run) => run.mode !== "plan" && !isRewind(run) && (taken?.has(run.run_id) ?? true),
    );
    if (changing !== undefined)
      return (await system.call("run.get", { run_id: changing.run_id })).contract.editable_scope;
    const session: MethodResults["ledger.session_get"] = await system.call("ledger.session_get", {
      session_id,
    });
    session_id = session.parent_session_id;
    if (session_id === null) break;
    const turn = session.forked_from_turn ?? 0;
    const { nodes } = await new SessionTrees(system).read(session_id);
    const before = nodes.filter(({ entry }) => entry.turn_index <= turn);
    taken = new Set(before.map(({ run_id }) => run_id));
  }
  return contract.editable_scope;
}
