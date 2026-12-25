/** A conversation of before, as the kernel has it. */
import type { KernelClient, RunSummary } from "@harness/protocol";
import { SessionMessages } from "@harness/runtime";
import { UsageError } from "../errors.ts";
import { isRewind } from "../runs.ts";
import { earlier } from "../work/begin.ts";
import type { Last } from "./choices.ts";
import type { Waiting } from "./view.ts";

export interface Conversation {
  readonly sessionId: string;
  /** The runs of its last tasks, the newest one first. A rewind is none: whoever goes on has the limits of the task before it. */
  readonly runs: readonly RunSummary[];
  /** For a fork without a run of its own: the limits of the conversation that it is from, as on the command line. */
  readonly before: Last | null;
  /** The words that no run has read yet. */
  readonly waiting: readonly Waiting[];
}

const MOST_RUNS = 20;
const MOST_LISTED = 500;

export async function findConversation(system: KernelClient, typed: string): Promise<Conversation> {
  const { sessions } = await system.call("ledger.session_list", { limit: 500 });
  const like = sessions.filter((one) => one.session_id.startsWith(typed));
  const [session] = like;
  if (session === undefined) throw new UsageError(`there is no session "${typed}"`);
  if (like.length > 1)
    throw new UsageError(`"${typed}" is the beginning of ${like.length} sessions. Type more of it`);
  const { session_id } = session;
  const listed = await system.call("run.list", { session_id, limit: MOST_LISTED });
  const runs = listed.runs.filter((run) => !isRewind(run)).slice(0, MOST_RUNS);
  const isFork = runs.length === 0 && session.parent_session_id != null;
  const waiting = await new SessionMessages(system, session_id).waiting();
  return {
    sessionId: session_id,
    runs,
    before: isFork ? await earlier(system, session_id, "") : null,
    waiting: waiting.flatMap(({ id, text, kind }) => (kind === "job" ? [] : [{ id, text, kind }])),
  };
}

const HAS_ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

export const hasEnded = ({ state }: Pick<RunSummary, "state">): boolean => HAS_ENDED.has(state);
