/** Which runs are accounts of the harness: they hold the money of a trial, and no program ever works in one. */
import type { MethodResults } from "@harness/protocol";
import { read } from "./kernel.ts";
import type { KernelLine } from "./sessions.ts";
import type { ListedRun } from "./wire.ts";

type Told = MethodResults["run.list"]["runs"][number];

/** The harness gives the conversation of an account this word for a model: nobody speaks in it. */
const NO_MODEL = "none";
const ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

export class Accounts {
  readonly #system: KernelLine | null;
  /** By the ID of the conversation. What one is for never changes. */
  readonly #known = new Map<string, boolean>();

  /** Without the connection of the system nobody can tell an account from another run. */
  constructor(system: KernelLine | null) {
    this.#system = system;
  }

  /** Whether the runs of this conversation are accounts. */
  async holds(session_id: string): Promise<boolean> {
    if (this.#system === null) return false;
    const known = this.#known.get(session_id);
    if (known !== undefined) return known;
    const { model_profile } = await read(this.#system, (kernel) =>
      kernel.call("ledger.session_get", { session_id }),
    );
    const isAccount = model_profile === NO_MODEL;
    this.#known.set(session_id, isAccount);
    return isAccount;
  }

  /** The kernel would give an account to whoever asks, and so it tells it as lost. For a person nothing is lost there. */
  mark(runs: readonly Told[]): Promise<readonly Omit<ListedRun, "conversation">[]> {
    return Promise.all(
      runs.map(async (run) => {
        const is_account = !ENDED.has(run.state) && (await this.holds(run.session_id));
        return { ...run, is_account, is_lost: run.is_lost && !is_account };
      }),
    );
  }
}
