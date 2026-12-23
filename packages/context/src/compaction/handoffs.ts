/** The handoff of a compaction in the kernel: one for each session and epoch, whoever writes it and how often (plan H6, A). */
import type { JsonValue, KernelClient } from "@harness/protocol";
import { codeOf } from "../errors.ts";
import type { PinnedState } from "../state.ts";

export interface NewHandoff {
  readonly sessionId: string;
  readonly epoch: number;
  readonly pinned: PinnedState;
  readonly summary: string;
}

export interface Handoff extends NewHandoff {
  readonly handoffId: string;
  readonly createdAt: string;
}

export interface HandoffStore {
  latest(sessionId: string): Promise<Handoff | null>;
  /** Writes the handoff of an epoch. Null: the epoch has another one already. The same one again is no second one. */
  save(handoff: NewHandoff): Promise<Handoff | null>;
}

type HandoffRecord = NonNullable<Awaited<ReturnType<typeof latestRecord>>>;
const latestRecord = (kernel: Pick<KernelClient, "call">, sessionId: string) =>
  kernel.call("ledger.get_latest_handoff", { session_id: sessionId });

export class KernelHandoffs implements HandoffStore {
  readonly #kernel: Pick<KernelClient, "call">;

  constructor(kernel: Pick<KernelClient, "call">) {
    this.#kernel = kernel;
  }

  async latest(sessionId: string): Promise<Handoff | null> {
    const record = await latestRecord(this.#kernel, sessionId);
    return record === null ? null : fromRecord(record);
  }

  async save(given: NewHandoff): Promise<Handoff | null> {
    const { pinned } = given;
    try {
      const { handoff } = await this.#kernel.call("ledger.save_handoff", {
        project_id: pinned.project_id,
        repo_root: pinned.repo_root,
        git_branch: pinned.git_branch,
        session_id: given.sessionId,
        compaction_epoch: given.epoch,
        active_contract: (pinned.active_contract ?? null) as JsonValue | null,
        open_acs: pinned.open_acs,
        pinned_state: pinned as unknown as JsonValue,
        summary_md: given.summary,
      });
      return fromRecord(handoff);
    } catch (error) {
      if (codeOf(error) === "ERR_COMMAND_CONFLICT") return null;
      throw error;
    }
  }
}

function fromRecord({ handoff_id, content, created_at }: HandoffRecord): Handoff {
  return {
    handoffId: handoff_id,
    sessionId: content.session_id,
    epoch: content.compaction_epoch,
    // It was a valid state when it was written, and the comparison after the compaction reads every field again.
    pinned: content.pinned_state as unknown as PinnedState,
    summary: content.summary_md,
    createdAt: created_at,
  };
}
