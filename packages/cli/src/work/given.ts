/** What people have answered to the questions that the kernel keeps for one run, whichever surface they sat at. */
import { setTimeout as pause } from "node:timers/promises";
import type { KernelClient } from "@harness/protocol";

/** By the ID of the approval. Null: nobody has answered it, and no yes to it will come. */
export type Given = ReadonlyMap<string, boolean | null>;

const LOOK_EVERY_MS = 400;
const SAID: Readonly<Record<string, boolean>> = { approved: true, denied: false };

export class GivenAnswers {
  readonly #kernel: Pick<KernelClient, "call">;
  readonly #runId: string;

  constructor(kernel: Pick<KernelClient, "call">, runId: string) {
    this.#kernel = kernel;
    this.#runId = runId;
  }

  /** What the kernel has of these now. */
  async now(ids: readonly string[]): Promise<{ readonly given: Given; readonly isOver: boolean }> {
    const { approvals } = await this.#kernel.call("run.review", { run_id: this.#runId });
    const answers = new Map(approvals.answers.map((one) => [one.approval_id, one.status]));
    const open = new Set(approvals.questions.map(({ approval }) => approval.approval_id));
    return {
      given: new Map(ids.map((id) => [id, SAID[answers.get(id) ?? ""] ?? null])),
      isOver: ids.every((id) => answers.has(id) || !open.has(id)),
    };
  }

  /** Waits until none of them waits any more. */
  async all(ids: readonly string[], signal: AbortSignal): Promise<Given> {
    while (!signal.aborted) {
      const { given, isOver } = await this.now(ids);
      if (isOver) return given;
      await pause(LOOK_EVERY_MS, null, { signal }).catch(() => null); // intentionally ignored: the loop looks at the signal
    }
    return new Map();
  }
}
