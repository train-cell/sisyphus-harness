/**
 * The shape of one method of the table: who may call it, whether it writes, whether its parameters carry a
 * `command_id`, and the checks of its parameters and of its answer. The kernel's table
 * (crates/harness-kernel/src/table.rs) and its handlers are the source; `harness-kernel --methods` is the check
 * (test/client/methods-table.test.ts).
 */
import type { Check } from "../checks.ts";

export type Who = "anonymous" | "owner" | "system" | "worker" | "device";

/**
 * Who may call a method: any caller, the owner or the system, the system only, the owner only, the worker of the run only, also a
 * worker that reads its run, or a person (the owner, or a device that the owner paired).
 */
export const ANY: readonly Who[] = ["anonymous", "owner", "system", "worker", "device"];
export const OWNER_SYSTEM: readonly Who[] = ["owner", "system"];
/** The same, and a device that acts for the owner. The kernel looks whether it does. */
export const OWNER_SYSTEM_DEVICE: readonly Who[] = ["owner", "system", "device"];
export const SYSTEM: readonly Who[] = ["system"];
export const OWNER: readonly Who[] = ["owner"];
export const WORKER: readonly Who[] = ["worker"];
export const PERSON: readonly Who[] = ["owner", "device"];
export const WORKER_READ: readonly Who[] = ["owner", "system", "worker"];

/**
 * How a repeat of the call behaves, as the kernel's table says (`--methods`): `command_id` answers the first answer
 * again for the same command ID; `same_key` changes nothing new when repeated with the same key; `not_safe` changes
 * something again and is never repeated by the client; `none` is a read, which has no rule.
 */
export type Repeat = "command_id" | "same_key" | "not_safe" | "none";

/** The names of the parameter and answer types, as the kernel prints them; `params` is null for a method without any. */
export interface TypeNames {
  readonly params: string | null;
  readonly result: string;
}

export interface Spec<P, R> {
  readonly principals: readonly Who[];
  readonly writes: boolean;
  readonly repeat: Repeat;
  /** How long a call waits when the caller does not say. Only for a method whose answer can take longer than others. */
  readonly deadlineMs?: number;
  readonly types: TypeNames;
  readonly params: Check<P>;
  readonly result: Check<R>;
}

/**
 * For a method that gives a run to somebody else. The kernel first waits up to 25 seconds for the end of the old commands
 * (`SANDBOX_END` in crates/harness-kernel/src/guards.rs). Who gave up before that would not have the token of the run.
 */
export const AFTER_OLD_COMMANDS = { deadlineMs: 30_000 } as const;

/** The specs of a namespace, typed against its interface: each method's parameters and result. */
export type Specs<T> = {
  readonly [M in keyof T]: T[M] extends { params: infer P; result: infer R } ? Spec<P, R> : never;
};

/** Parameters of a method with none. */
export type NoParams = Record<never, never>;
