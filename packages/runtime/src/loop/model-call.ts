/**
 * One answer of the model for the vendored loop: the request, its repeats, and the strict check of what came back. The
 * loop sees one stream, whatever happened below. A text that a failed attempt had already shown is taken back by an
 * event, and the next attempt starts from the beginning.
 */
import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Message,
  ToolCall,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { type CheckedAnswer, type CheckedCall, checkAnswer } from "../checks/answer.ts";
import type { ToolShape } from "../checks/arguments.ts";
import type { Clock } from "../clock.ts";
import type { AttemptEnd } from "../kernel/run-store.ts";
import { boundTo, signedIn, without } from "../providers/bound.ts";
import type { ModelAttempt, ModelRequest, ProviderAdapter } from "../providers/types.ts";
import type { Takeover } from "../retry/keys.ts";
import {
  type AttemptFailure,
  classify,
  hasNoKey,
  isOfKey,
  limitEnds,
  mayHaveWorked,
  type RetryRule,
  type SharedRetries,
  THINKING_NOT_TAKEN,
  TOO_LARGE_REASON,
  waitBeforeRetry,
} from "../retry/policy.ts";
import type { Fewer } from "./pictures.ts";
import type { StreamPiece } from "./ports.ts";
import type { AttemptUse } from "./spend.ts";

/** A model on this computer may first have to be loaded, so the first sign of an answer may take long. */
export interface Patience {
  readonly firstEventMs: number;
  readonly betweenEventsMs: number;
}
export const DEFAULT_PATIENCE: Patience = { firstEventMs: 600_000, betweenEventsMs: 120_000 };

/**
 * How long a stream may stay quiet after this event. At `/v1/responses`, after a thought has begun (`start` or `thinking_start`), the
 * first-event wait applies: the words of a thought are not shown there, and one can be tens of thousands of tokens long
 * (https://developers.openai.com/api/docs/guides/reasoning, read on 2026-12-28; it does not say how long that takes). Everywhere else the wait between two pieces is the short one.
 */
export function waitAfter(
  event: { readonly type: string },
  dialects: readonly string[],
  patience: Patience,
): number {
  const beginsThought = event.type === "start" || event.type === "thinking_start";
  return beginsThought && dialects.includes("openai-responses")
    ? patience.firstEventMs
    : patience.betweenEventsMs;
}

/** When an attempt began and when its pieces came, on the clock of the run (plan §15, `ttft_ms` and `decode_tps`). */
export interface AttemptTiming {
  readonly startedMs: number;
  /** The first and the last piece of text or arguments. Null when no piece came. */
  readonly firstMs: number | null;
  readonly lastMs: number | null;
  readonly pieces: number;
}

export interface Attempted {
  readonly attempt: ModelAttempt;
  /** Bytes of the text and arguments that came, for the estimate of an unknown use. */
  readonly outputBytes: number;
  readonly timing?: AttemptTiming;
}

/** What the record of the budget hears about an attempt. What the provider has said is kept apart from what we estimate. */
export function endOf({ attempt }: Attempted, use: AttemptUse, costUsd: number | null): AttemptEnd {
  if (!mayHaveWorked(attempt)) return { outcome: "not_made" };
  const { usage: counts, ended } = attempt.wire();
  const atMost = { tokens: use.tokens, costUsd: use.cost };
  if (counts === null) return { outcome: "unknown", atMost };
  const { inputTotal, output } = counts;
  const tokens = inputTotal === null || output === null ? null : inputTotal + output;
  return { outcome: "used", tokens, costUsd, atMost, inputTokens: ended ? inputTotal : null };
}

/** A limit of the provider with a known end, for whoever says whether the run may wait for it. */
export interface LimitWait {
  /** As the receipt would name it: `provider_rate_limit` or `provider_quota`. */
  readonly reason: string;
  /** The words of the provider, or null. */
  readonly said: string | null;
  readonly untilMs: number;
  readonly waitMs: number;
  /** False when the time of the run is over before the limit is. Then the run does not wait, and whoever is asked can only say so. */
  readonly fits: boolean;
}

export interface ModelCall {
  readonly adapter: ProviderAdapter;
  readonly request: Omit<ModelRequest, "context" | "signal" | "admit">;
  readonly tools: ReadonlyMap<string, ToolShape>;
  readonly turn: number;
  readonly rule: RetryRule;
  readonly shared: SharedRetries;
  readonly patience: Patience;
  readonly clock: Clock;
  readonly random: () => number;
  /**
   * Before every attempt, when nobody's patience has begun yet: waits until the model has room for this run. First the place and then the
   * budget, so that nobody holds back money while others work. False when the run is over meanwhile.
   */
  readonly mayBegin: () => Promise<boolean>;
  /** The conversation as it goes out: the record has only the names of its pictures. */
  readonly filled: (messages: readonly Message[]) => Promise<Message[]>;
  /** The signatures of the thinking that the provider has refused in this run. It is not sent again. */
  readonly notTaken: Set<string>;
  /** For every attempt, when its body is written: takes the budget for it. Null when a limit leaves none, and then the run is over. */
  readonly admit: ModelRequest["admit"];
  /** Gives each attempt somebody who reads along. True: nobody wants the rest of the answer, and what came of it is taken back. */
  readonly reader?: () => ((piece: StreamPiece) => boolean) | null;
  /** After an answer that a reader has ended, when its use is counted. */
  readonly onStopped?: () => Promise<void>;
  /**
   * For a request that the provider says is too large, before anything else is cut: the conversation with fewer pictures, or null when none is
   * left in it. It is asked again until then.
   */
  readonly fewerPictures?: (messages: readonly Message[]) => Fewer | null;
  /**
   * For a request that the provider says is too large: the messages cut to be sent again, or null when nothing can be cut. It is asked
   * once per answer; the second refusal ends the attempts.
   */
  readonly shorter?: (messages: readonly Message[]) => Message[] | null;
  /** After every attempt, good or bad: its use counts. */
  readonly onAttempt: (done: Attempted) => Promise<void>;
  /**
   * Before the wait. What it writes must be written before the next attempt begins. `untilMs`: the end of a limit that the run waits for.
   * `fewer`: the conversation from now on, without the pictures that were too much. `takeover`: another key of the provider goes on.
   */
  readonly onRetry: (
    failure: AttemptFailure,
    made: number,
    waitMs: number,
    untilMs?: number,
    fewer?: Fewer,
    takeover?: Takeover,
  ) => Promise<void>;
  /** When no repeat of its own is left and the limit of the provider has a known end: whether the run waits until then. */
  readonly mayWait?: (failure: AttemptFailure, untilMs: number) => Promise<boolean>;
  /** A whole answer as it may be kept and shown, without the keys that the kernel keeps. */
  readonly withoutKeys: (message: AssistantMessage) => Promise<AssistantMessage>;
  readonly onAnswer: (message: AssistantMessage, checked: CheckedAnswer) => void;
  /**
   * When the attempts are over and none has gone through. What it writes stands in the record before the end of the run. `key`: the one of several
   * keys that the provider does not take, or that the kernel does not send.
   */
  readonly onFailure: (failure: AttemptFailure, key?: string) => Promise<void>;
  /** An error of the runtime itself, not of the provider. */
  readonly onBroken: (error: unknown) => void;
}

export function streamAnswer(
  call: ModelCall,
  context: TranscriptContext,
  signal: AbortSignal,
): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  let last: AssistantMessage | null = null;
  // The loop puts the answer into its list while it comes in. A repeat must ask with the list as it was before.
  const before = [...context.messages];
  const work = async () => {
    let named: readonly Message[] = before;
    let messages = await call.filled(named);
    let started = false;
    let shortened = false;
    const { keys } = call.adapter;
    /** Since the last wait. More than there are other keys would be a second round. */
    let takeovers = 0;
    for (let made = 1; ; made += 1) {
      const hasPlace = !signal.aborted && (await call.mayBegin());
      if (!hasPlace || signal.aborted) return end(out, last ?? emptyMessage(call), "aborted");
      const quiet = new AbortController();
      let isRefused = false;
      const broken: unknown[] = [];
      const startedMs = call.clock.now();
      const key = keys?.first(startedMs);
      const attempt = call.adapter.stream({
        ...call.request,
        ...(key === undefined ? {} : { key }),
        context: { ...context, messages: without(messages, call.notTaken) },
        signal: AbortSignal.any([signal, quiet.signal]),
        admit: async (weight) => {
          try {
            const admitted = await call.admit(weight);
            isRefused = admitted === null;
            return admitted;
          } catch (error) {
            // The vendor client would make an ordinary failure of it, and a repeat would hide that the record is broken.
            broken.push(error);
            throw error;
          }
        },
      });
      let stoodStill = false;
      const giveUp = () => {
        stoodStill = true;
        quiet.abort();
      };
      let stopTimer = call.clock.after(call.patience.firstEventMs, giveUp);
      let outputBytes = 0;
      let firstMs: number | null = null;
      let lastMs: number | null = null;
      let pieces = 0;
      const stopsAt = call.reader?.() ?? null;
      let isUnwanted = false;
      for await (const event of attempt.events) {
        stopTimer();
        stopTimer = call.clock.after(
          waitAfter(event, call.adapter.dialects, call.patience),
          giveUp,
        );
        if (event.type === "done" || event.type === "error" || isUnwanted) continue;
        // The loop adds a message for each `start`, so only the first attempt may begin one.
        if (event.type === "start" && started) continue;
        started = started || event.type === "start";
        const same = withTextDelta(event);
        if ("delta" in same) {
          outputBytes += Buffer.byteLength(same.delta);
          pieces += 1;
          lastMs = call.clock.now();
          firstMs ??= lastMs;
        }
        const piece = stopsAt === null ? null : pieceOf(same);
        isUnwanted = piece !== null && stopsAt?.(piece) === true;
        // Whoever shows the text would have to take this piece back again.
        if (isUnwanted) quiet.abort();
        else out.push(same);
      }
      stopTimer();
      last = await attempt.events.result();
      if (broken.length > 0) throw broken[0];
      if (isRefused) return end(out, last, "aborted");
      const timing = { startedMs, firstMs, lastMs, pieces };
      await call.onAttempt({ attempt, outputBytes, timing });
      if (signal.aborted) return end(out, last, "aborted");
      if (isUnwanted) {
        await call.onStopped?.();
        return end(out, last, "aborted");
      }

      const wire = attempt.wire();
      if (last.stopReason === "error" || last.stopReason === "aborted" || !wire.ended) {
        if (wire.tooLarge) return finish(call, out, withoutContent(last), attempt);
        let failure = classify(attempt, last.errorMessage ?? "", stoodStill);
        const isTooLarge = failure.reason === TOO_LARGE_REASON;
        const fewer = isTooLarge ? (call.fewerPictures?.(named) ?? null) : null;
        if (fewer !== null) {
          await call.onRetry(failure, made, 0, undefined, fewer);
          named = fewer.messages;
          messages = await call.filled(named);
          // The provider is well: this attempt takes none away from a later trouble.
          made -= 1;
          continue;
        }
        if (isTooLarge && !shortened && call.shorter !== undefined) {
          const cut = call.shorter(messages);
          if (cut !== null) {
            shortened = true;
            messages = cut;
            await call.onRetry(failure, made, 0);
            continue;
          }
        }
        /** The kernel does not have the key, and the one that goes on has to wait for its own limit. */
        let gone: { readonly failure: AttemptFailure; readonly takeover: Takeover } | undefined;
        if (keys !== undefined && key !== undefined) {
          const now = call.clock.now();
          const takeover = keys.takeover(key, failure, now);
          if (takeover !== null && keys.may(takeover.key, now) && takeovers < keys.size - 1) {
            takeovers += 1;
            await call.onRetry(failure, made, 0, undefined, undefined, takeover);
            // Nothing is wrong with the request, so the repeats of a later trouble are all there.
            made -= 1;
            continue;
          }
          if (takeover !== null && hasNoKey(failure)) gone = { failure, takeover };
          failure = keys.toWaitFor(failure, now);
        }
        let wait = leavesOut(call, failure, messages)
          ? 0
          : waitBeforeRetry(call.rule, failure, made, call.shared, call.random);
        let until: number | undefined;
        if (wait === null) {
          const ends = limitEnds(failure, call.clock.now());
          const waits = ends !== null && (await call.mayWait?.(failure, ends)) === true;
          if (signal.aborted) return end(out, last, "aborted");
          if (!waits) {
            const isNamed = keys !== undefined && keys.size > 1 && isOfKey(failure);
            await call.onFailure(failure, isNamed ? key : undefined);
            return end(out, last, "error");
          }
          until = ends;
          // The question can have taken long. After the limit the repeats of a request count from the beginning.
          wait = Math.max(0, ends - call.clock.now());
          made = 0;
        }
        await call.onRetry(gone?.failure ?? failure, made, wait, until, undefined, gone?.takeover);
        takeovers = 0;
        try {
          await call.clock.sleep(wait, signal);
        } catch (error) {
          if (!signal.aborted) throw error;
          return end(out, last, "aborted");
        }
        continue;
      }
      return finish(call, out, last, attempt);
    }
  };
  work().catch((error: unknown) => {
    call.onBroken(error);
    end(out, last ?? emptyMessage(call), "aborted");
  });
  return out;
}

/** The thinking of before stays away from now on. False when all that there is stays away already, so that nobody asks without an end. */
function leavesOut(call: ModelCall, failure: AttemptFailure, sent: readonly Message[]): boolean {
  if (failure.reason !== THINKING_NOT_TAKEN) return false;
  const news = signedIn(sent).filter((signature) => !call.notTaken.has(signature));
  for (const signature of news) call.notTaken.add(signature);
  return news.length > 0 && call.shared.take();
}

/** The vendor adapter passes on whatever a strange server sent as a piece of text. Everybody after it relies on text. */
function withTextDelta(event: AssistantMessageEvent): AssistantMessageEvent {
  if (!("delta" in event) || typeof event.delta === "string") return event;
  return { ...event, delta: JSON.stringify(event.delta) ?? "" };
}

/** What somebody who reads along sees of an event. */
function pieceOf(event: AssistantMessageEvent): StreamPiece | null {
  const isEnd = event.type === "text_end" || event.type === "toolcall_end";
  if (event.type === "text_delta" || event.type === "text_end") {
    const delta = isEnd ? "" : (event as { delta: string }).delta;
    return { kind: "text", index: event.contentIndex, tool: "", delta, isEnd };
  }
  if (event.type === "toolcall_delta" || event.type === "toolcall_end") {
    const part = event.partial.content[event.contentIndex];
    const tool = part?.type === "toolCall" ? part.name : "";
    const delta = isEnd ? "" : (event as { delta: string }).delta;
    return { kind: "arguments", index: event.contentIndex, tool, delta, isEnd };
  }
  return null;
}

/** Checks a whole answer and passes it on in the form in which it stays in the conversation. */
async function finish(
  call: ModelCall,
  out: AssistantMessageEventStream,
  given: AssistantMessage,
  attempt: ModelAttempt,
): Promise<void> {
  const { message, checked } = readAnswer(given, attempt, call.tools, call.turn);
  // The calls are carried out as they were checked, and only what is kept of them has no key.
  const written = await call.withoutKeys(message);
  call.onAnswer(written, checked);
  const reason =
    written.stopReason === "toolUse" || written.stopReason === "length"
      ? written.stopReason
      : "stop";
  out.push({ type: "done", reason, message: { ...written, stopReason: reason } });
}

/** A whole answer as it stays in the conversation, and what the strict checks say about it. */
export function readAnswer(
  given: AssistantMessage,
  attempt: ModelAttempt,
  tools: ModelCall["tools"],
  turn: number,
): { readonly message: AssistantMessage; readonly checked: CheckedAnswer } {
  const message = boundTo(withWholeText(given), attempt.stoodBefore());
  const checked = checkAnswer(attempt.wire(), tools, sayableIn(message));
  return { message: asWritten(message, checked, turn), checked };
}

/** The record and the providers take only text without broken letters, and a strange server may send no text at all. */
function withWholeText(message: AssistantMessage): AssistantMessage {
  const content = message.content.map((part) => {
    if (part.type === "thinking" && typeof part.thinking !== "string") {
      return { ...part, thinking: "" };
    }
    if (part.type !== "text") return part;
    return { ...part, text: typeof part.text === "string" ? part.text.toWellFormed() : "" };
  });
  return { ...message, content };
}

function sayableIn(message: AssistantMessage): boolean {
  return message.content.some((part) => part.type === "text" && part.text.trim() !== "");
}

function end(
  out: AssistantMessageEventStream,
  message: AssistantMessage,
  reason: "error" | "aborted",
): void {
  out.push({ type: "error", reason, error: { ...message, stopReason: reason } });
}

/** An answer that was too large is not kept. The model hears that it was, and tries again. */
function withoutContent(message: AssistantMessage): AssistantMessage {
  const text = "(This answer was larger than allowed. It was removed.)";
  return { ...message, content: [{ type: "text", text }], stopReason: "length" };
}

const SENDABLE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The answer with its calls as the wire had them. The vendor adapter repairs broken arguments and joins mixed calls, so
 * its version of a call is not what the model wrote. A refused answer also stays in the conversation, and a provider
 * accepts it again only when every call has its own ID, a possible name and an object as arguments.
 */
function asWritten(
  message: AssistantMessage,
  checked: CheckedAnswer,
  turn: number,
): AssistantMessage {
  const taken = new Set<string>();
  const written = checked.calls.map(
    (call, index): ToolCall => ({
      type: "toolCall",
      id: ownId(call, index, turn, taken),
      name: SENDABLE_NAME.test(call.name) ? call.name : "unknown_tool",
      arguments: call.values,
      ...(call.signature === undefined ? {} : { thoughtSignature: call.signature }),
    }),
  );
  const theirs = message.content.filter((part) => part.type === "toolCall");
  if (theirs.length !== written.length) {
    const others = message.content.filter((part) => part.type !== "toolCall");
    return { ...message, content: [...others, ...written] };
  }
  // The same calls, each at its place, with what the provider wants back beside it (a signature).
  let next = 0;
  const content = message.content.map((part) => {
    const mine = part.type === "toolCall" ? written[next++] : undefined;
    if (part.type !== "toolCall" || mine === undefined) return part;
    // The strict check has decided. A second opinion of the vendor would make the loop skip a call that others wait for.
    const { argumentsError: _theirs, ...kept } = part;
    return { ...kept, ...mine };
  });
  return { ...message, content };
}

function ownId(call: CheckedCall, index: number, turn: number, taken: Set<string>): string {
  const usable = call.id !== "" && call.defect?.code !== "ERR_CALL_ID_MISSING";
  let id = usable ? call.id : `call_${turn}_${index + 1}`;
  while (taken.has(id)) id = `${id}_${index + 1}`;
  taken.add(id);
  return id;
}

function emptyMessage(call: ModelCall): AssistantMessage {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  return {
    role: "assistant",
    content: [],
    api: call.adapter.dialects[0] ?? "openai-completions",
    provider: call.adapter.id,
    model: call.request.model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost },
    stopReason: "aborted",
    timestamp: call.clock.now(),
  };
}
