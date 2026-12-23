/**
 * The shape of one method of the table: who may call it, whether it writes, whether its parameters carry a
 * `command_id`, and the checks of its parameters and of its answer. The kernel's table
 * (crates/harness-kernel/src/table.rs) and its handlers are the source; `harness-kernel --methods` is the check
 * (test/client/methods-table.test.ts).
 */
import type { Check } from "../checks.ts";

export type Who = "anonymous" | "owner" | "system" | "worker";

/** Who may call a method: any caller, the owner or the system, the system only, or a worker that reads its run. */
export const ANY: readonly Who[] = ["anonymous", "owner", "system", "worker"];
export const OWNER_SYSTEM: readonly Who[] = ["owner", "system"];
export const SYSTEM: readonly Who[] = ["system"];
export const WORKER_READ: readonly Who[] = ["owner", "system", "worker"];

export interface Spec<P, R> {
  readonly principals: readonly Who[];
  readonly writes: boolean;
  readonly commandId: boolean;
  readonly params: Check<P>;
  readonly result: Check<R>;
}

/** The specs of a namespace, typed against its interface: each method's parameters and result. */
export type Specs<T> = {
  readonly [M in keyof T]: T[M] extends { params: infer P; result: infer R } ? Spec<P, R> : never;
};

/** Parameters of a method with none. */
export type NoParams = Record<never, never>;
