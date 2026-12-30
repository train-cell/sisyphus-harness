/**
 * The record of a run, as the loop needs it (plan H1, H4). The loop writes here before anybody sees a thing, and a worker
 * that takes the run over reads here what the one before it did. There are two versions: over the kernel, and in memory.
 */
import type {
  ContractTypes,
  EffectIntent,
  EffectOutcome,
  MethodParams,
  MethodResults,
} from "@harness/protocol";

export type Run = ContractTypes["Run"];
export type RunEvent = ContractTypes["RunEvent"];
export type RunState = ContractTypes["RunState"];
export type RunEventType = ContractTypes["RunEventType"];
export type ResultReceipt = ContractTypes["ResultReceipt"];
export type EffectRef = ContractTypes["EffectRef"];
export type JsonRecord = { readonly [key: string]: unknown };

export interface NewEvent {
  readonly type: RunEventType;
  /** Small. Long content is kept with `keep`, and the event names its handles. */
  readonly payload: JsonRecord;
  readonly nextState?: RunState;
  readonly reason?: string;
  /** Effects that the event prepares. They are dispatched one by one afterwards. */
  readonly effects?: readonly EffectIntent[];
  /** The message that the event names. It is kept together with the event, or not at all. */
  readonly message?: KeptMessage;
  /** The place in the session that the next entry comes after. The payload gets it too, for a worker that goes on. */
  readonly follows?: Follows;
}

/** An entry of the session, and the turn from which the turns of the entries after it are counted on. */
export interface Follows {
  /** Null: the entries begin anew, beside what the session has already. */
  readonly entry: string | null;
  readonly turn: number;
}

/** The place that an event of the record names, or null. */
export function followsIn(event: RunEvent): Follows | null {
  const { follows } = event.payload as { readonly follows?: Follows };
  return follows ?? null;
}

export interface KeptMessage {
  /** The exact message, of any length. The payload gets its handles as `message`. Without it no model gets the message (`delivers`). */
  readonly content?: string;
  /** What the session gets. The payload gets its ID as `entry_id`. */
  readonly entry?: Entry;
  /**
   * The message that waited for the session and now is this one. It is delivered with the event or not at all. When nobody waits
   * under this ID any more, the event is refused with `ERR_NOT_FOUND`, and nothing of it is kept.
   */
  readonly delivers?: string;
}

export interface WrittenEvent {
  readonly seq: number;
  /** In the order of the effects of the event. */
  readonly effectIds: readonly string[];
  /** What the record added to the payload for the message. */
  readonly names: MessageNames;
}

export interface MessageNames {
  /** The handles of the content, in order. */
  readonly message?: readonly string[];
  readonly entry_id?: string;
  readonly delivers?: string;
}

/** A run as it stands when a worker begins with it. */
export interface OpenedRun {
  readonly run: Run;
  /** What earlier workers wrote. Frames of model text are left out. */
  readonly events: readonly RunEvent[];
  readonly openEffects: readonly EffectRef[];
}

/** What a receipt must say about the run. */
export interface RunAccount {
  readonly openEffects: readonly EffectRef[];
  readonly approvals: readonly string[];
}

export interface Entry {
  readonly role: ContractTypes["SessionRole"];
  readonly turn: number;
  /** Text for people and for the search. The exact message is kept beside it. */
  readonly text: string;
}

/** The most that one attempt to get an answer may use, by a high estimate (plan H8). */
export interface AttemptWish {
  /** Counted over the whole run, also when another worker goes on with it. A repeat is an attempt of its own. */
  readonly attempt: number;
  /** Absent for a request beside the turns: what the owner allows a turn then holds for this request alone. */
  readonly turn?: number;
  readonly providerId: string;
  readonly modelId: string;
  readonly tokensHigh: number;
  /** 0 for what costs nothing, and null when nobody knows the price. */
  readonly costUsdHigh: number | null;
}

/** Tokens and dollars. Null for what nobody knows. */
export interface Amount {
  readonly tokens: number | null;
  readonly costUsd: number | null;
}

/** What is used of one limit that is set. Whatever is reserved or not known yet counts too, as it does for the limit itself. */
export interface LimitUse {
  /** The limit of this run, or what the owner allows this provider in a day, and all runs together in a day or a month. */
  readonly limit: "run" | "provider" | "day" | "month";
  readonly what: "tokens" | "money";
  /** Tokens, or US dollars. */
  readonly spent: number;
  readonly most: number;
}

/** How an attempt ended. What it can have used at most counts for a number that nobody knows, when it is less than the estimate. */
export type AttemptEnd =
  | ({
      readonly outcome: "used";
      readonly atMost: Amount;
      /** The whole input as the provider has counted it. Null when it has not said it, and when its answer did not come to its end. */
      readonly inputTokens: number | null;
    } & Amount)
  | { readonly outcome: "unknown"; readonly atMost: Amount }
  | { readonly outcome: "not_made" };

/** Why a worker must stop although nobody told it so directly. */
export type Interruption =
  /** The run has ended, for example because somebody cancelled it. Its receipt stands. */
  | { readonly kind: "ended" }
  /** This worker no longer holds the run, or cannot reach the record. It may write nothing more. */
  | { readonly kind: "lost"; readonly error: Error };

/** Texts for the kernel, which takes the keys that it keeps out of them. The pieces are one text, in the order in which it comes. */
export type TextsWithKeys = MethodParams["trust.redact_many"];
export type TextsWithoutKeys = MethodResults["trust.redact_many"];
export type TextPiece = TextsWithKeys["pieces"][number];

export interface RunStore {
  readonly runId: string;
  /** Aborted with an `Interruption` as its reason. */
  readonly interrupted: AbortSignal;
  open(): Promise<OpenedRun>;
  append(event: NewEvent): Promise<WrittenEvent>;
  /** Text of the model while it comes in. */
  text(text: string): Promise<void>;
  /** What may be kept and shown of these texts. Only whoever keeps the keys knows them. Nothing is written. */
  withoutKeys(asked: TextsWithKeys): Promise<TextsWithoutKeys>;
  dispatch(effectId: string): Promise<void>;
  settle(effectId: string, outcome: EffectOutcome): Promise<void>;
  /** After somebody has looked at the world and knows what became of an unknown effect. */
  reconcile(effectId: string): Promise<void>;
  /**
   * Takes budget for one attempt before it begins, and returns the name of the charge. It is refused with `ERR_BUDGET_EXHAUSTED` or
   * `ERR_PRICE_UNKNOWN` when a limit is in the way: of this run, of a run above it, or of the owner.
   */
  reserve(wish: AttemptWish): Promise<string>;
  /** Says how the attempt ended. A charge that nobody ends stays counted. */
  settleCharge(chargeId: string, end: AttemptEnd): Promise<void>;
  /** What is used now of each limit that would hold for a request to this provider. Nothing is reserved by asking. */
  limitsUsed(providerId: string): Promise<readonly LimitUse[]>;
  account(): Promise<RunAccount>;
  /** Whether `rewind` would bring something back now of what this run has changed. */
  canRewind(): Promise<boolean>;
  /** Keeps content of any length and returns its handles, in order. */
  keep(content: string | Uint8Array): Promise<readonly string[]>;
  read(handles: readonly string[]): Promise<string>;
  /** As `read`, for content that need not be text. */
  bytes(handles: readonly string[]): Promise<Buffer>;
  /** The receipt of the run when it has ended, by whomever. */
  receipt(): Promise<ResultReceipt | null>;
  /** Ends the run. Returns the receipt that stands: when the run had ended before, that is the earlier one. */
  finish(receipt: ResultReceipt): Promise<ResultReceipt>;
  close(): Promise<void>;
}

/** One piece of kept content: the inline limit of the blob store. */
export const PIECE_BYTES = 1 << 20;

/** The content in pieces of bytes. A letter may be cut, so the pieces are joined before they become text again. */
export function piecesOf(content: string | Uint8Array): Buffer[] {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
  if (bytes.length === 0) return [bytes];
  const pieces: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
    pieces.push(bytes.subarray(at, at + PIECE_BYTES));
  }
  return pieces;
}

const HANDLE = /^evidence:\/\/([0-9a-f]{64})$/;

export const handleOf = (sha256: string): string => `evidence://${sha256}`;

export function digestIn(handle: string): string {
  const digest = HANDLE.exec(handle)?.[1];
  if (digest === undefined) throw new TypeError("this handle names no kept content");
  return digest;
}
