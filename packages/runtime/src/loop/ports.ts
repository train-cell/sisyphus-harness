/**
 * What the loop is given from outside: tools, the gate in front of them, the checks at the end and the words of the user.
 * The loop knows no tool and no permission rule itself (plan 5.1): it only passes every call through the gate.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { ContractTypes, EffectIntent, JsonValue } from "@harness/protocol";
import type { ToolShape } from "../checks/arguments.ts";
import type { JobEnd } from "../jobs/report.ts";
import type { EffectRef } from "../kernel/run-store.ts";
import type { ShownPicture } from "./pictures.ts";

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
  /** It starts a job that goes on when the call has ended, so nobody sees at the end of the call what it has done. */
  readonly background?: boolean;
  /**
   * The files of the project that a command names and can change, as far as they are there when this is asked. Whoever keeps files before a
   * change keeps these too when git ignores them, because then nobody else has them.
   */
  readonly named?: (signal: AbortSignal) => Promise<NamedFiles>;
}

export interface NamedFiles {
  readonly paths: readonly string[];
  /** False when the command has more names than anybody has looked at. */
  readonly isAll: boolean;
}

export interface PlannedCall extends ToolCall {
  readonly plan: ToolPlan;
  /**
   * The calls of the same answer that stand behind this one, in their order. Nobody has planned them, and each comes to the gate at its turn. Whoever
   * asks a person about this call can ask about them, too (plan §6.2).
   */
  readonly later?: readonly ToolCall[];
}

/** Numbers about the work of a call, for its trace alone (plan §15): never a word of it. What nobody knows is left out. */
export interface WorkFacts {
  /** True: a command behind the wall of the kernel, or a script in its own closed place. */
  readonly sandboxed?: boolean;
  /** Only of a program that ended by itself. */
  readonly exitCode?: number;
  /** The size of the whole output, before anybody made it shorter. */
  readonly outputBytes?: number;
  /** Where all of the output is kept, when the model did not get all of it. */
  readonly handle?: string;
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
  /** The command has not ended: it goes on as a job, and nobody has seen what it changes from here on. */
  readonly goesOn?: boolean;
  /**
   * Of a failure: only the person can change what stands in its way, so its text is for them too, and not for the model alone. Words of its own are
   * for them in the place of the text.
   */
  readonly tellsPerson?: true | string;
  readonly facts?: WorkFacts;
  /** What the model sees beside the text, when it is a model that sees. The loop keeps them. */
  readonly pictures?: readonly ShownPicture[];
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

/**
 * What a runner says of a check. A result names one thing that was kept. When a command has written on both of its outputs, that is what it has
 * said, and `errors` names what it has written as errors. It stands in the record of the run and not in the receipt.
 */
export type CheckAnswer = CheckResult & { readonly errors?: string };

/** Decides one acceptance check. A check that it cannot decide is `missing`, never `passed`. */
export interface CheckRunner {
  run(check: AcceptanceCheck, signal: AbortSignal): Promise<CheckAnswer>;
}

/** What the program has to say since the last question, oldest first. Each text is given out once. The words of a person come with the inbox. */
export type Steering = () => Promise<readonly Told[]>;

/** What the program says: words, and pictures beside them when it has some. */
export type Told = string | { readonly text: string; readonly pictures?: readonly ShownPicture[] };

/** A message that waits in the record for this run. */
export interface WaitingMessage {
  readonly id: string;
  readonly text: string;
  /** The end of the job, when this message is the report of one. */
  readonly job?: JobEnd | undefined;
  /**
   * A person has written it, so the model has to read it before it changes anything more: calls that change something and have not begun are
   * not run. False for what the program says, for example how a job has ended.
   */
  readonly holds: boolean;
}

/** Agents that work beside a run, which goes on meanwhile. The run does not end before it has heard them. */
export interface Beside {
  /** How many of them have not said their last word. */
  atWork(): number;
  /** Until one of them has ended, or for a moment: the person may say something meanwhile. Ends at once with the signal. */
  moment(signal: AbortSignal): Promise<void>;
}

/**
 * What waits for this run in the record, oldest first. To ask changes nothing: a message is delivered by the event that brings
 * it into the conversation. So it comes once, also when a worker is lost in between.
 */
export type Inbox = () => Promise<readonly WaitingMessage[]>;

/** A place in a session from which a new run goes on: an entry, and the conversation up to it (`SessionTrees`). */
export interface History {
  /** Null: the run begins the conversation anew, and the session has other entries beside it. */
  readonly entry: string | null;
  /** The last turn of the session, whatever branch it is on. The turns of the new run are counted on from it. */
  readonly turn: number;
  readonly messages: readonly Message[];
  /** Where the record of this project has messages of them already, each by itself. Whoever keeps the context writes none of those again. */
  readonly kept?: { readonly projectId: string; readonly handles: readonly string[] };
}

/** Asks the model of the run something beside the conversation, once and without tools (`aside.ts`). It throws when there is no whole answer. */
export type AskAside = (
  question: { readonly system: string; readonly user: string },
  signal: AbortSignal,
) => Promise<string>;

/**
 * Asked before every request, for example to compact a conversation that has become too long. A list of messages takes the place
 * of the conversation for this request and all later ones, also for a worker that takes the run over. Null changes nothing.
 */
export type ContextDoor = (at: {
  readonly turn: number;
  readonly messages: readonly Message[];
  readonly ask: AskAside;
  readonly signal: AbortSignal;
}) => Promise<readonly Message[] | null>;

/** A piece of an answer, in the order in which it came. */
export interface StreamPiece {
  /** What the model says, or the arguments of a call as JSON. What it only thinks is nobody's business. */
  readonly kind: "text" | "arguments";
  /** The place of the part in the answer. */
  readonly index: number;
  /** The tool of the call, or an empty text. */
  readonly tool: string;
  readonly delta: string;
  /** The part has ended. */
  readonly isEnd: boolean;
}

/** Words for the model that it needs before it goes on. */
export interface Interjection {
  readonly name: string;
  readonly text: string;
}

export interface AnswerWatcher {
  /** Whoever gives words here stops the answer. They are added to the conversation, and the model answers again. */
  see(piece: StreamPiece): Interjection | null;
}

/**
 * Reads along while an answer comes in. It costs the model nothing until it stops an answer. The watcher sees in the messages what
 * was added before, also by another run of the session.
 */
export interface StreamWatch {
  /** Before each request. Null: nobody has to read along with this answer. */
  begin(at: { readonly turn: number; readonly messages: readonly Message[] }): AnswerWatcher | null;
}
