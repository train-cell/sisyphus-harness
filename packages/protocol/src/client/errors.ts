/**
 * The one error class of the TypeScript kernel client (plan H1, decision 0002). Every failure has a code, a retry
 * class, safe details and an outcome. The outcome says whether the call may have run in the kernel.
 */
import { inspect } from "node:util";

import type { JsonValue } from "../reader.ts";

/**
 * not_sent: the request never reached the kernel, so nothing ran.
 * answered: the kernel answered with this error, so the answer is known.
 * unknown_outcome: the request was written and no answer came (a lost connection, a deadline, an abort or a
 * protocol violation). The call may have run; only the same command ID is safe to send again.
 */
export type Outcome = "not_sent" | "answered" | "unknown_outcome";

/** Same classes as the kernel's `retry` field (rpc.schema.json, RetryClass). */
export type Retry = "never" | "safe" | "after_reconcile";

export interface KernelErrorInit {
  readonly code: string;
  readonly message: string;
  readonly outcome: Outcome;
  readonly retry?: Retry;
  readonly details?: Record<string, JsonValue>;
  readonly rpcCode?: number | null;
}

export class KernelError extends Error {
  readonly code: string;
  readonly retry: Retry;
  readonly details: Readonly<Record<string, JsonValue>>;
  readonly outcome: Outcome;
  /** The JSON-RPC number when the kernel answered; null for failures of the client itself. */
  readonly rpcCode: number | null;

  constructor(init: KernelErrorInit) {
    super(init.message);
    this.name = "KernelError";
    this.code = init.code;
    this.retry = init.retry ?? "never";
    this.details = init.details ?? {};
    this.outcome = init.outcome;
    this.rpcCode = init.rpcCode ?? null;
  }

  override toString(): string {
    return `${this.name} ${this.code} (${this.outcome}): ${this.message}`;
  }

  toJSON(): Record<string, JsonValue> {
    return {
      code: this.code,
      retry: this.retry,
      outcome: this.outcome,
      message: this.message,
      details: this.details,
      rpc_code: this.rpcCode,
    };
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

/** ERR_COMMAND_CONFLICT: the command ID was used with another method or other content. Nothing changed. Never retried. */
export class CommandConflictError extends KernelError {
  constructor(init: KernelErrorInit) {
    super(init);
    this.name = "CommandConflictError";
  }
}

/** ERR_STALE_BASE: the expected revision is not the stored one. Nothing changed. Never retried. */
export class StaleBaseError extends KernelError {
  constructor(init: KernelErrorInit) {
    super(init);
    this.name = "StaleBaseError";
  }
}

/**
 * ERR_NEEDS_REVIEW: a store command stopped where no known state explains it. A person must look at it before this
 * command can be repeated. Never retried.
 */
export class NeedsReviewError extends KernelError {
  constructor(init: KernelErrorInit) {
    super(init);
    this.name = "NeedsReviewError";
  }
}

const TYPED: Readonly<Record<string, new (init: KernelErrorInit) => KernelError>> = {
  ERR_COMMAND_CONFLICT: CommandConflictError,
  ERR_STALE_BASE: StaleBaseError,
  ERR_NEEDS_REVIEW: NeedsReviewError,
};

/** The error for a kernel code: the typed class when the code has one, otherwise a KernelError. */
export function kernelErrorFor(init: KernelErrorInit): KernelError {
  const make = TYPED[init.code] ?? KernelError;
  return new make(init);
}
