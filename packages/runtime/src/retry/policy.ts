/**
 * When a model request may be sent again (plan H8: "a small shared ceiling and backoff"). Asking a model changes nothing
 * outside, so a request that failed can be repeated. Its tools cannot: they run only after a whole answer, and their
 * results are in the conversation of the next request, so a repeat never runs a tool again.
 */
import type { ContractTypes } from "@harness/protocol";
import type { ModelAttempt } from "../providers/types.ts";
import { wordsOfProvider } from "./provider-words.ts";

export type RetryRule = ContractTypes["RetryRule"];

export const FAILURE_CLASSES = [
  "rate_limit",
  "overloaded",
  "server_error",
  "timeout",
  "connection",
  "cut",
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export const DEFAULT_RETRY: RetryRule = {
  max_attempts: 2,
  backoff_base_ms: 500,
  retry_on: [...FAILURE_CLASSES],
};
/** All requests of a run share this many repeats, so that a broken provider ends the run soon. */
export const DEFAULT_SHARED_RETRIES = 8;
const MAX_BACKOFF_MS = 30_000;
/** A provider that asks for a longer wait than this is not available for this run. */
export const MAX_RETRY_AFTER_MS = 120_000;

export interface AttemptFailure {
  /** Null: a repeat would fail the same way. */
  readonly kind: FailureClass | null;
  /** A state reason of the run, when this failure ends it. */
  readonly reason: string;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  /** The moment, on the clock of the world, from which the provider says that it takes requests again. Null when it names none. */
  readonly untilMs: number | null;
  /** Why it was refused, for a person: in the words of the provider, or in ours when the request was not sent. Null when nobody has said why. */
  readonly said: string | null;
  /** The code with which a rule of ours, or the kernel, has kept the request from leaving. Absent: it was sent, or nobody knows. */
  readonly code?: string;
}

/** The provider takes no request at the moment. */
const OVERLOADED: readonly number[] = [503, 529];
const PAYMENT_REQUIRED = 402;
/**
 * A limit of money, which comes with the status of a limit of a minute, and at Anthropic also as a bad request. Nothing passes by waiting a
 * moment: somebody pays, raises the limit, or its month ends (developers.openai.com/api/docs/guides/error-codes and
 * platform.claude.com/docs/en/api/rate-limits, both read on 2026-12-28).
 */
const SPENT =
  /insufficient_quota|billing|credit[ _]balance|spend_limit|usage_limit_exceeded|reached your (?:specified )?(?:workspace )?api usage limits/i;
/** Anthropic says in words when a limit of money ends (the same page). Its clock is UTC. */
const REGAINED = /regain access on (\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2}) UTC/i;

/**
 * What a provider says of thinking that it does not take back: it is bound to another conversation, its signature is not theirs, or it is not
 * as it was (`providers/bound.ts`). The rest of the conversation is as good as before. The words come in any order: "Invalid `signature` in
 * `thinking` block" is one of them (platform.claude.com/docs/en/api/errors, read on 2026-12-28).
 */
const isNotItsThinking = (errorText: string): boolean =>
  /thinking/i.test(errorText) && /bound to|signature|cannot be modified/i.test(errorText);
/**
 * The same from OpenAI at `/v1/responses`, where thinking is a closed text and the items of one answer belong together
 * (`providers/reasoning.ts`). The code `invalid_encrypted_content` stands in its documentation
 * (developers.openai.com/api/docs/guides/error-codes, read on 2026-12-28). The words are from reports of others, and no page that was read
 * has them.
 */
const isNotItsItems = (errorText: string): boolean =>
  /invalid_encrypted_content|without its required/i.test(errorText) ||
  (/encrypted content/i.test(errorText) && /could not be/i.test(errorText));
export const THINKING_NOT_TAKEN = "thinking_not_taken";

/**
 * A request that is longer than the model takes: HTTP 413, or a 400 whose words say so. It is shortened once and sent again; the second
 * refusal ends the run with `TOO_LARGE_REASON`. On the pages of the providers stand `context_length_exceeded` (OpenAI), "prompt is too long"
 * and 413 (Anthropic), read on 2026-12-28 at the addresses above. The others are the words that the vendor client has collected
 * (`@earendil-works/pi-ai/dist/utils/overflow.js`): OpenAI and vLLM, Gemini, llama.cpp, LM Studio, Ollama and OpenRouter.
 */
const TOO_LARGE = new RegExp(
  [
    ...["context_length_exceeded", "request_too_large", "prompt (?:is )?too long"],
    ...["exceeds the context window", "maximum context length", "too many tokens"],
    ...["input token count.*exceeds the maximum", "exceeds the available context size"],
    "greater than the context length",
  ].join("|"),
  "i",
);
export const TOO_LARGE_REASON = "request_too_large";
/** The same, seen before the request has left: the conversation leaves no room for an answer. */
export const ERR_REQUEST_TOO_LARGE = "ERR_REQUEST_TOO_LARGE";

/** No money is left at the provider, or a limit of money there is reached. */
export const QUOTA_REASON = "provider_quota";

/** How the receipt of a run names a failure that ended it. */
const REASONS = {
  rate_limit: "provider_rate_limit",
  overloaded: "provider_overloaded",
  server_error: "provider_error",
  timeout: "provider_timeout",
  connection: "provider_unreachable",
  cut: "answer_cut",
} as const satisfies Record<FailureClass, string>;

/**
 * The failure of the provider that ended a run, or null when something else did. For the choice of another model a limit of money is a limit
 * like that of a minute: this provider takes no more now, and another one that the person allows may.
 */
export const failureIn = (stateReason: string | undefined): FailureClass | null =>
  stateReason === QUOTA_REASON
    ? "rate_limit"
    : (FAILURE_CLASSES.find((kind) => REASONS[kind] === stateReason) ?? null);

/** Whether the key of the request is at a limit there, of a time or of money. */
export const isLimit = ({ reason }: AttemptFailure): boolean =>
  reason === QUOTA_REASON || reason === REASONS.rate_limit;

/** Nobody has stored the key of this name, or the program of the person that prints it gave none. */
const NO_KEY: readonly (string | undefined)[] = ["ERR_SECRET_MISSING", "ERR_SECRET_COMMAND"];
/** Whether the kernel has no key to send. The request has not left. */
export const hasNoKey = ({ code }: AttemptFailure): boolean => NO_KEY.includes(code);

/** The statuses with which a provider refuses a key. */
const NOT_TAKEN: readonly (number | null)[] = [401, 403];
/** Whether the failure is about the key: the provider does not take it, or the kernel does not send it. */
export const isOfKey = (failure: AttemptFailure): boolean =>
  NOT_TAKEN.includes(failure.status) || failure.code === "ERR_DENIED" || hasNoKey(failure);

/** The moment that the provider names in its words, or null. */
function regainedAt(errorText: string): number | null {
  const [, day, hour] = REGAINED.exec(errorText) ?? [];
  const at = day === undefined ? Number.NaN : Date.parse(`${day}T${hour}:00Z`);
  return Number.isNaN(at) ? null : at;
}

/** Reads what went wrong from the wire and the HTTP answer, not from the text of an error where that can be avoided. */
export function classify(
  attempt: ModelAttempt,
  errorText: string,
  stoodStill: boolean,
): AttemptFailure {
  const http = attempt.http();
  const status = http?.status ?? null;
  const of = (
    kind: FailureClass | null,
    reason: string,
    // An answer that broke off is told by the vendor client, and those are no words of the provider.
    said = status !== null && status >= 400 ? wordsOfProvider(errorText) : null,
  ): AttemptFailure => ({
    ...{ kind, reason, status, said },
    retryAfterMs: http?.retryAfterMs ?? null,
    untilMs: reason === QUOTA_REASON ? regainedAt(errorText) : null,
  });
  // The provider knows better than its status whether the same request can go through.
  const broken = (kind: FailureClass) => of(http?.isFinal === true ? null : kind, REASONS[kind]);
  // It would grow as large again.
  if (attempt.wire().tooLarge) return of(null, "answer_too_large");
  // Also when the time was over before the request could leave: nobody has refused that one.
  if (stoodStill) return broken("timeout");
  const own = attempt.refused();
  if (own?.code === ERR_REQUEST_TOO_LARGE) return of(null, TOO_LARGE_REASON, own.message);
  if (own !== null) return { ...of(null, "provider_not_allowed", own.message), code: own.code };
  if (status === null) return broken("connection");
  if (status >= 200 && status < 300) {
    // The provider ended the answer itself, for example because of a content filter. A reason without the end signal is
    // no end: the answer was cut after it.
    if (attempt.wire().ended) return of(null, "provider_stopped", wordsOfProvider(errorText));
    return broken("cut");
  }
  if (status === 408) return broken("timeout");
  if (status === PAYMENT_REQUIRED) return of(null, QUOTA_REASON);
  if ((status === 429 || status === 400) && SPENT.test(errorText)) return of(null, QUOTA_REASON);
  if (status === 429) return broken("rate_limit");
  if (OVERLOADED.includes(status)) return broken("overloaded");
  if (status >= 500) return broken("server_error");
  if (status === 400 && (isNotItsThinking(errorText) || isNotItsItems(errorText)))
    return of(null, THINKING_NOT_TAKEN);
  if (status === 413 || (status === 400 && TOO_LARGE.test(errorText))) {
    return of(null, TOO_LARGE_REASON);
  }
  return of(null, "provider_refused");
}

/**
 * False when it is certain that the provider did no work for this request, so that it used nothing: a rule of ours stopped
 * it, or the provider refused it. After silence, and after an error inside the provider, nobody knows.
 */
export function mayHaveWorked(attempt: ModelAttempt): boolean {
  if (attempt.refused() !== null) return false;
  const status = attempt.http()?.status;
  if (status === undefined || (status >= 200 && status < 300) || status === 408) return true;
  return status >= 500 && !OVERLOADED.includes(status);
}

/** The repeats that all requests of one run share. */
export class SharedRetries {
  #left: number;

  constructor(limit: number = DEFAULT_SHARED_RETRIES) {
    this.#left = limit;
  }

  take(): boolean {
    if (this.#left <= 0) return false;
    this.#left -= 1;
    return true;
  }
}

/** A limit that was over a moment ago may still be counted, so nobody asks again sooner. */
const SHORTEST_LIMIT_MS = 60_000;

/**
 * The moment until which a limit of the provider holds, or null when it is no limit or when the provider does not say it. Only a wait that
 * somebody has allowed goes that far: a run by itself waits two minutes at most.
 */
export function limitEnds(
  { kind, reason, retryAfterMs, untilMs }: AttemptFailure,
  now: number,
): number | null {
  const until =
    reason === QUOTA_REASON
      ? untilMs
      : kind === "rate_limit" && retryAfterMs !== null
        ? now + retryAfterMs
        : null;
  return until === null ? null : Math.max(until, now + SHORTEST_LIMIT_MS);
}

/**
 * How long to wait before the next attempt, or null when there is none. `made` attempts of this request have failed.
 * `random` is from 0 up to 1: it spreads the repeats of several runs that failed at the same moment.
 */
export function waitBeforeRetry(
  rule: RetryRule,
  failure: AttemptFailure,
  made: number,
  shared: SharedRetries,
  random: () => number,
): number | null {
  if (failure.kind === null || !rule.retry_on.includes(failure.kind)) return null;
  if (made > rule.max_attempts) return null;
  if (failure.retryAfterMs !== null && failure.retryAfterMs > MAX_RETRY_AFTER_MS) return null;
  if (!shared.take()) return null;
  if (failure.retryAfterMs !== null) return failure.retryAfterMs;
  const backoff = Math.min(rule.backoff_base_ms * 2 ** (made - 1), MAX_BACKOFF_MS);
  return Math.round(backoff * (0.5 + random() / 2));
}
