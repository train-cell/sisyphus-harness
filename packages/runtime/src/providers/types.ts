/**
 * What the runtime knows about a model provider (plan 5.4, H4, H8). The vendor packages stay behind this interface:
 * the loop sees a stream, and a report of what really came over the wire.
 */
import type { AssistantMessageEventStream, TranscriptContext } from "@earendil-works/pi-ai";
import type { ContractTypes } from "@harness/protocol";
import type { ProviderKeys } from "../retry/keys.ts";
import type { Counts, UsageDialect } from "./usage.ts";
import type { Weight } from "./weight.ts";

/** The wire formats that an adapter speaks. */
export type Dialect = "openai-completions" | "openai-responses" | "anthropic-messages";

/** How much a model works on an answer. */
export type Effort = ContractTypes["EffortLevel"];

/** Dollars for a million tokens, with the day the price was read. A price without a date is not used. */
export interface Price {
  readonly inputPerMtok: number;
  readonly cachedInputPerMtok: number;
  /** What a token costs that is written to the cache. Absent: as other input. */
  readonly cacheWritePerMtok?: number;
  readonly outputPerMtok: number;
  readonly asOf: string;
}

export interface ModelInfo {
  readonly id: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  /** Null: nobody knows what it costs, or it runs on this computer. */
  readonly price: Price | null;
  /** The levels of effort that it takes. Absent: nobody has said that it takes one, and it is told none. */
  readonly efforts?: readonly (Effort | "none")[];
  /** The most that one picture can cost with it, whatever its size. Absent: nobody has said it, and the model gets no pictures. */
  readonly mostTokensPerPicture?: number;
}

/** Budget was taken for one request. */
export interface Admitted {
  /** The name of the reservation. The kernel sends nothing without one, and each one pays for one request. */
  readonly chargeId: string;
  /** How long the answer may become. It is never more than the request asked for. */
  readonly maxOutputTokens: number;
}

export interface ModelRequest {
  readonly model: ModelInfo;
  readonly context: TranscriptContext;
  readonly signal: AbortSignal;
  readonly maxOutputTokens: number;
  /** One of the levels that the model takes (`effortFor`). Absent: the model works as it does by itself. */
  readonly effort?: Effort | "none";
  /** Asks the provider to keep the prefix of the conversation in its cache. */
  readonly cache: boolean;
  /** The session, for providers that route by it. Sent only together with `cache`. */
  readonly sessionId?: string;
  /**
   * Takes the budget for this one request, and is asked when its body is written, before anything leaves. Null when a limit leaves none:
   * then nothing is sent.
   */
  readonly admit: (weight: Weight) => Promise<Admitted | null>;
  /** The name of the key that it takes, where the provider has several (`ProviderAdapter.keys`). */
  readonly key?: string;
}

/** One tool call as it came over the wire, before anybody repaired or joined anything. */
export interface WireCall {
  readonly id: string;
  readonly name: string;
  /** The argument text exactly as the model wrote it. */
  readonly args: string;
  /** The dialect's own signal says that this call arrived whole. */
  readonly complete: boolean;
  /** Pieces of two calls came under one position, so nobody can say what belongs to which. */
  readonly mixed: boolean;
  /** What the provider wants back with this call, word for word. Only some give one. */
  readonly signature?: string;
}

/** What one response said on the wire. */
export interface WireReport {
  readonly calls: readonly WireCall[];
  /** The dialect's own signal says that the response ended. */
  readonly ended: boolean;
  /** The reason that the provider gave for the end, in its own words. */
  readonly finish: string | null;
  /** The output limit cut the response. */
  readonly cutByLength: boolean;
  /** The response grew over the limit of the runtime, which then stopped reading it. */
  readonly tooLarge: boolean;
  /** Null when the provider reported nothing. */
  readonly usage: Counts | null;
}

export interface HttpAnswer {
  readonly status: number;
  /** How long the provider asks to wait. Null when it does not say. */
  readonly retryAfterMs: number | null;
  /** The provider says that the same request will not go through, whatever its status promises. Absent: it says nothing about that. */
  readonly isFinal?: boolean;
}

/** One request to a model. The stream never throws: a failure is its last event. */
export interface ModelAttempt {
  readonly events: AssistantMessageEventStream;
  /** Complete only after the stream has ended. */
  wire(): WireReport;
  /** Null when no HTTP answer came. */
  http(): HttpAnswer | null;
  /** Why the request was never sent: a rule of the runtime refused it, or somebody stopped it first. Known after the end of the stream. */
  refused(): { readonly code: string; readonly message: string } | null;
  /** The name of all that the model has read before this answer, where thinking is bound to it (`bound.ts`). Null elsewhere. */
  stoodBefore(): string | null;
}

export interface ProviderAdapter {
  /** The provider ID that a task contract names in `allowed_providers`. */
  readonly id: string;
  readonly dialects: readonly Dialect[];
  /** The endpoint is on this computer. */
  readonly local: boolean;
  /** How this provider says that a tool call is complete. */
  readonly toolCallSignal: string;
  readonly usageDialect: UsageDialect;
  /** The names of its keys, when the person has given it several. */
  readonly keys?: ProviderKeys;
  /** The model as it was configured, or null. */
  model(id: string): ModelInfo | null;
  /**
   * The model IDs that the endpoint offers now. Through the kernel this needs a reservation too, although it costs nothing. `reads` hears of
   * each model of which the list says how many tokens it reads at once. `key`: the name of the key to ask with, where there are several.
   */
  listModels(
    signal: AbortSignal,
    chargeId?: string,
    reads?: (id: string, contextWindow: number) => void,
    key?: string,
  ): Promise<readonly string[]>;
  stream(request: ModelRequest): ModelAttempt;
}
