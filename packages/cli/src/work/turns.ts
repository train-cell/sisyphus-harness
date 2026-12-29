/** What the model had at one turn of a run, from the snapshot of that turn. */
import type {
  ContractTypes,
  JsonValue,
  KernelClient,
  MethodResults,
  RouteRecord,
} from "@harness/protocol";
import type { MadeFiles } from "@harness/tools";
import { codeOf } from "../cause.ts";
import type { Story } from "./story.ts";

type Run = ContractTypes["Run"];
type Snapshot = MethodResults["ledger.get_turn_snapshots"];

export interface Told {
  readonly run: Run;
  readonly story: Story;
  /** Who was chosen for it and why, oldest first. More than one when somebody has changed the model on the way. */
  readonly routes: readonly RouteRecord[];
  /** The run that took the task over from this one. */
  readonly next_run_id: string | null;
  /** The session from which this conversation was forked. */
  readonly forked_from: { readonly session_id: string; readonly turn: number } | null;
  /** Who has asked for the run, and through what. Only the commands that tell a run as a whole look for it. */
  readonly came_from?: CameFrom;
  /** Its program should be at work and is gone. Looked for by the same commands. */
  readonly is_lost?: boolean;
  /** The files that it wrote. Looked for by the same commands. */
  readonly made?: MadeFiles;
}

/** The same two words that each turn of its trace has. `origin_id` is null when the kernel does not list the run any more. */
export interface CameFrom {
  readonly origin_id: ContractTypes["OriginId"] | null;
  readonly surface: ContractTypes["Surface"];
}

export interface TurnContext {
  /** Tokens in each part of the context, as the kernel counted them. */
  readonly tokens: JsonValue;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly changed_files: number;
  readonly messages: number;
  /** A summary stood in the place of the oldest messages. */
  readonly has_summary: boolean;
  readonly hooks: JsonValue;
  readonly compaction: JsonValue | null;
}

/** What the model had before a turn. Null when nothing was kept of it. */
export async function contextOf(
  system: KernelClient,
  { run, story }: Pick<Told, "run" | "story">,
  turn: number,
): Promise<TurnContext | null> {
  let kept: Snapshot;
  try {
    kept = await system.call("ledger.get_turn_snapshots", {
      session_id: run.session_id,
      turn_index: (story.follows?.turn ?? 0) + turn,
    });
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
  const pinned = kept.pinned_state as unknown as ContractTypes["PinnedSessionState"];
  // Two branches of one session count their turns alike. The snapshot is the one of the branch that came first.
  if (pinned.active_contract !== undefined && pinned.active_contract.run_id !== run.run_id)
    return null;
  const refs = kept.messages_manifest as unknown as readonly ContractTypes["MessageRef"][];
  return {
    tokens: kept.context_budget,
    branch: pinned.git_branch,
    commit: pinned.git_head_sha,
    changed_files: pinned.modified_files.length,
    // The first place is the prompt.
    messages: Math.max(0, new Set(refs.map(({ position }) => position)).size - 1),
    has_summary: refs.some(({ role }) => role === "summary"),
    hooks: kept.hooks_executed,
    compaction: kept.compaction_diff,
  };
}
