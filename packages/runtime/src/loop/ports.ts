/**
 * What the loop is given from outside: tools, the gate in front of them, the checks at the end and the words of the user.
 * The loop knows no tool and no permission rule itself (plan 5.1): it only passes every call through the gate.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { ContractTypes, EffectIntent, JsonValue } from "@harness/protocol";
import type { ToolShape } from "../checks/arguments.ts";
import type { EffectRef } from "../kernel/run-store.ts";

export type TaskContract = ContractTypes["TaskContract"];
export type AcceptanceCheck = ContractTypes["AcceptanceCheck"];
export type CheckResult = ContractTypes["CheckResult"];

export interface ToolSpec extends ToolShape {
  readonly toolClass: ContractTypes["ToolClass"];
  /** False only for a tool that never changes anything, in no way. Such calls run side by side. */
  readonly changes: boolean;
}

export interface ToolCall {
  readonly contract: TaskContract;
  readonly turn: number;
  /** The ID that the model gave the call. Unique within its answer only. */
  readonly callId: string;
  readonly tool: ToolSpec;
  readonly values: { readonly [name: string]: JsonValue };
}

/** What a call would do, worked out without doing it. */
export interface ToolPlan {
  /** One line for people, for example the command. The host takes secrets out. */
  readonly summary: string;
  /** Everything outside that the call changes. Empty for a tool that changes nothing. */
  readonly effects: readonly EffectIntent[];
}

export interface PlannedCall extends ToolCall {
  readonly plan: ToolPlan;
}

export interface ToolOutcome {
  readonly ok: boolean;
  /** A stable code of the failure. */
  readonly code?: string;
  /** The whole output. The loop shortens it for the model and keeps all of it. */
  readonly text: string;
  /**
   * What became of the effects. When it is missing, a success did them and a failure left them unknown: a failure is
   * no proof that nothing happened.
   */
  readonly effect?: "done" | "none" | "unknown";
}

export interface ToolHost {
  readonly tools: readonly ToolSpec[];
  plan(call: ToolCall, signal: AbortSignal): Promise<ToolPlan>;
  run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome>;
  /** Looks at the world: did this effect happen? It changes nothing. */
  probe?(effect: EffectRef, signal: AbortSignal): Promise<"applied" | "not_applied" | "unknown">;
}

export type GateDecision =
  | { readonly allow: true }
  | {
      readonly allow: false;
      readonly code: string;
      /** For the model: what is not allowed, and what is. */
      readonly reason: string;
    };

/** Permissions and rules. It is asked about every call, right before the call, and never remembered. */
export interface ToolGate {
  check(call: PlannedCall, signal: AbortSignal): Promise<GateDecision>;
}

/** Decides one acceptance check. A check that it cannot decide is `missing`, never `passed`. */
export interface CheckRunner {
  run(check: AcceptanceCheck, signal: AbortSignal): Promise<CheckResult>;
}

/** What the user has written since the last question, oldest first. Each text is given out once. */
export type Steering = () => Promise<readonly string[]>;

/** A message that waits in the record for this run. */
export interface WaitingMessage {
  readonly id: string;
  readonly text: string;
  /** The model has to read it before it changes anything more: calls that change something and have not begun are not run. */
  readonly holds: boolean;
}

/**
 * What waits for this run in the record, oldest first. To ask changes nothing: a message is delivered by the event that brings
 * it into the conversation. So it comes once, also when a worker is lost in between.
 */
export type Inbox = () => Promise<readonly WaitingMessage[]>;

/** A place in a session from which a new run goes on: an entry, and the conversation up to it (`SessionTrees`). */
export interface History {
  readonly entry: string;
  /** The last turn of the session, whatever branch it is on. The turns of the new run are counted on from it. */
  readonly turn: number;
  readonly messages: readonly Message[];
}

/**
 * Asked before every request, for example to compact a conversation that has become too long. A list of messages takes the place
 * of the conversation for this request and all later ones, also for a worker that takes the run over. Null changes nothing.
 */
export type ContextDoor = (at: {
  readonly turn: number;
  readonly messages: readonly Message[];
  readonly signal: AbortSignal;
}) => Promise<readonly Message[] | null>;
