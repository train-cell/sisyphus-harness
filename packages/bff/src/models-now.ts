/**
 * The shape of the monitor's models (plan §14 "Hardware and model monitor", §15): what a server on this computer has in memory, and the
 * last call of each model of today. The program that starts the server reads them (`packages/cli/src/web/models-now.ts`); the page shows them.
 */
import type { LastCall } from "./metrics.ts";

/** One model in memory, as its server says it. Each part is null when the server does not say it. */
export interface LoadedModel {
  /** The name that the server gives the model. */
  readonly name: string;
  /** The memory that the model takes, in bytes. */
  readonly memory_bytes: number | null;
  /** When the model stays in memory, in milliseconds since 1970. */
  readonly until_ms: number | null;
}

export interface ModelNow {
  readonly model_id: string;
  /** The newest call of this model in the last 24 hours, or null when nobody made one: that is "not measured", never 0. */
  readonly last_call: LastCall | null;
}

export interface ProviderNow {
  readonly provider_id: string;
  /**
   * `answers`: a model server on this computer answered. `wants_key`: it is there and answers nobody without its key, which only the kernel
   * has. `does_not_answer`: it did not, within a second. `not_asked`: it is not on this computer, and nobody asks it.
   */
  readonly server: "answers" | "wants_key" | "does_not_answer" | "not_asked";
  /** The models in memory, when the server says what they are. Null when that is not known, or nobody answered. */
  readonly loaded: readonly LoadedModel[] | null;
  /**
   * The requests of this harness to it now, and how many of them wait for the first piece of their answer. Zeros are said by the kernel: null
   * means that it did not answer. What other programs ask the same server is not in it.
   */
  readonly requests: { readonly open: number; readonly waiting: number } | null;
  readonly models: readonly ModelNow[];
}

/** What the monitor shows of the owner's models, as of `read_at`. */
export interface ModelsNow {
  readonly read_at: number;
  /** The model that the owner has chosen is not in memory, and another one is: work in the background waits, so that it puts none out. */
  readonly holds_background: boolean;
  readonly providers: readonly ProviderNow[];
}
