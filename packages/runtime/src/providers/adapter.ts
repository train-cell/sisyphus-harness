/**
 * The adapters of the three streamed dialects, over the vendor package pi-ai (plan 5.4). pi-ai writes the request and reads
 * the stream. Everything that must be ours is around it: the transport with its keys and headers, the reader of the raw
 * events, no hidden retry, no state on the server, and a limit on the size of a response.
 */
import type {
  AssistantMessageEventStream,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { parseStrict } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import type { ProviderKeys } from "../retry/keys.ts";
import { ERR_REQUEST_TOO_LARGE } from "../retry/policy.ts";
import { retryAfterMs, saysFinal } from "../retry/retry-after.ts";
import { type Tied, withBoundThinking } from "./bound.ts";
import type { CredentialBroker } from "./credentials.ts";
import { EFFORT_LEVELS } from "./effort.ts";
import { compatOf, habitsOf, withSignatures } from "./habits.ts";
import { CLOSED_THINKING, withBoundReasoning } from "./reasoning.ts";
import { ResponsesWire } from "./responses-wire.ts";
import { isLoopback } from "./this-computer.ts";
import {
  type Carrier,
  endpointUrl,
  type FetchFunction,
  guardedFetch,
  NO_KEY,
  type SentRequest,
} from "./transport.ts";
import type {
  Admitted,
  Dialect,
  HttpAnswer,
  ModelAttempt,
  ModelInfo,
  ModelRequest,
  ProviderAdapter,
} from "./types.ts";
import type { UsageDialect } from "./usage.ts";
import { answerIn, type Body, LEAST_ANSWER_RESPONSES, weightOf, withAnswerOf } from "./weight.ts";
import { AnthropicWire, fields, OpenAiWire, type WireReader } from "./wire.ts";

/** What speaks with the providers. A run loads it with its first request, and `packages/cli/src/code-keeper.ts` keeps its compiled code before that. */
export const loadClients = () =>
  Promise.all([
    import("@earendil-works/pi-ai/api/anthropic-messages"),
    import("@earendil-works/pi-ai/api/openai-completions"),
    import("@earendil-works/pi-ai/api/openai-responses"),
  ]);

/** One response is far smaller. More than this is a broken or a hostile server. */
const DEFAULT_MAX_RESPONSE_BYTES = 32 << 20;
const MAX_MODEL_LIST_BYTES = 4 << 20;
/** The client of each vendor is loaded with the first request. Together they have 350 files, and most commands ask no model. */
const [openAi, responses, anthropic] = [
  openAICompletionsApi(),
  openAIResponsesApi(),
  anthropicMessagesApi(),
];

export interface AdapterOptions {
  /** The provider ID of the task contracts, for example `local-ollama`. */
  readonly id: string;
  /** Both forms of OpenAI: up to and with `/v1`. Anthropic: without it. */
  readonly baseUrl: string;
  readonly models: readonly ModelInfo[];
  /** Needed for every endpoint outside this computer that has no carrier. */
  readonly broker?: CredentialBroker;
  /** Sends the requests itself, with the key. In this product the kernel does (`kernelCarrier`). */
  readonly carrier?: Carrier;
  /** The names of its keys, when it has several. The carrier adds the one that a request names. */
  readonly keys?: ProviderKeys;
  /** Hears of each request that this process sends itself (`kernelScale`). */
  readonly onSent?: (sent: SentRequest) => Promise<void>;
  /** Hears once for each request that the first piece of its answer is there. Nobody waits for it, and it never fails (`kernelBegun`). */
  readonly onBegun?: (chargeId: string) => Promise<void>;
  readonly fetch?: FetchFunction;
  readonly maxResponseBytes?: number;
  readonly now?: () => number;
}

/** The body as it leaves, and what stood before its answer where the thinking of the model is bound to it. */
type Finished = Pick<Tied, "body"> & Partial<Tied>;

/** Each level of the vendor client under the name that the server reads, or null when this model does not take it. */
const levelsOf = (efforts: NonNullable<ModelInfo["efforts"]>) => ({
  ...{ off: efforts.includes("none") ? "none" : null, minimal: null },
  ...Object.fromEntries(
    EFFORT_LEVELS.map((level) => [level, efforts.includes(level) ? level : null]),
  ),
});

interface DialectParts {
  readonly dialect: Dialect;
  readonly usageDialect: UsageDialect;
  readonly toolCallSignal: string;
  /** The shortest answer that the form takes. A budget that leaves less is no budget for this request. */
  readonly least: number;
  readonly modelsPath: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly reader: () => WireReader;
  /** What the server at this address wants to have changed in the body that the vendor client has written. */
  readonly finish: (body: Body, request: ModelRequest, provider: string, host: string) => Finished;
  readonly open: (
    model: ModelInfo,
    provider: string,
    baseUrl: string,
    context: TranscriptContext,
    options: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
}

/** With a prefix no name here is one of the providers that pi-ai treats in a special way. */
const nameOf = (provider: string): string => `endpoint:${provider}`;

function modelOf<A extends Dialect>(
  api: A,
  info: ModelInfo,
  provider: string,
  baseUrl: string,
): Omit<Model<A>, "compat"> {
  return {
    id: info.id,
    name: info.id,
    api,
    provider: nameOf(provider),
    baseUrl,
    // Without a number for it the vendor client leaves a picture out, and says so in its place.
    input: info.mostTokensPerPicture === undefined ? ["text"] : ["text", "image"],
    // Costs are counted by usage.ts, which keeps an unknown number unknown.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // The vendor client says nothing of the effort to a model that does not take one, and only what stands here to one that does.
    reasoning: info.efforts !== undefined,
    ...(info.efforts === undefined ? {} : { thinkingLevelMap: levelsOf(info.efforts) }),
    contextWindow: info.contextWindow + VENDOR_MARGIN - marginOf(info.contextWindow),
    maxTokens: info.maxOutputTokens,
  };
}

/**
 * The vendor client keeps this many tokens of the window free, because it estimates the input (`CONTEXT_SAFETY_TOKENS` in its
 * `api/simple-options.js`, version 1.11.0). It lowers the answer for that, and uses the window for nothing else.
 */
const VENDOR_MARGIN = 4_096;
/** Of a small window that would be most of it, and a model with 6,000 tokens would be asked for an answer of one. */
const marginOf = (window: number): number => Math.min(VENDOR_MARGIN, Math.ceil(window / 8));

const OPENAI: DialectParts = {
  dialect: "openai-completions",
  usageDialect: "openai",
  toolCallSignal: OpenAiWire.signal,
  least: 1,
  modelsPath: "models",
  headers: {},
  reader: () => new OpenAiWire(),
  finish: (body, { model, context }, provider, host) => ({
    body: habitsOf(host).signsCalls
      ? withSignatures(body, context, { provider: nameOf(provider), model: model.id })
      : body,
  }),
  open: (model, provider, baseUrl, context, options) =>
    openAi.streamSimple(
      {
        ...modelOf("openai-completions", model, provider, baseUrl),
        compat: compatOf(habitsOf(new URL(baseUrl).hostname), model.id),
      },
      context,
      options,
    ),
};

/**
 * The body without a word that the harness does not mean. The provider keeps nothing. The vendor client asks for a summary of the thinking,
 * which nobody here would read and which some owners get only after they have shown who they are. The closed thinking is asked for only where
 * a level of effort is named: OpenAI gives it without the word too (`reasoning.ts`), and of a model that does not think it is known from reports
 * of others that it refuses the word.
 */
function plainly({ reasoning, include: _theirs, ...body }: Body): Body {
  const effort = fields(reasoning)?.effort;
  const isThinking = effort !== undefined && effort !== "none";
  return {
    ...body,
    store: false,
    ...(effort === undefined ? {} : { reasoning: { effort } }),
    ...(isThinking ? { include: [CLOSED_THINKING] } : {}),
  };
}

const RESPONSES: DialectParts = {
  dialect: "openai-responses",
  usageDialect: "openai-responses",
  toolCallSignal: ResponsesWire.signal,
  least: LEAST_ANSWER_RESPONSES,
  modelsPath: "models",
  headers: {},
  reader: () => new ResponsesWire(),
  finish: (body, { context }) => withBoundReasoning(plainly(body), context.messages),
  open: (model, provider, baseUrl, context, options) =>
    responses.streamSimple(
      {
        ...modelOf("openai-responses", model, provider, baseUrl),
        compat: {
          supportsDeveloperRole: false,
          // Without a word about it the provider makes the parameters of a tool strict by itself, and changes them for that.
          supportsStrictMode: true,
          promptCacheKeyMode: habitsOf(new URL(baseUrl).hostname).takesCacheKey
            ? "enabled"
            : "disabled",
        },
      },
      context,
      options,
    ),
};

const ANTHROPIC: DialectParts = {
  dialect: "anthropic-messages",
  usageDialect: "anthropic",
  toolCallSignal: AnthropicWire.signal,
  least: 1,
  modelsPath: "v1/models",
  headers: { "anthropic-version": "2023-06-01" },
  reader: () => new AnthropicWire(),
  finish: (body, { context }) => withBoundThinking(body, context.messages),
  open: (model, provider, baseUrl, context, options) =>
    anthropic.streamSimple(
      {
        ...modelOf("anthropic-messages", model, provider, baseUrl),
        // A thread keeps the conversation on the server, so the request would no longer show what the model reads.
        // Its models that take an effort choose by themselves when they think. Only Claude Opus 4.5 does not, and it is on its way out
        // (https://platform.claude.com/docs/en/build-with-claude/effort, read on 2026-12-28).
        compat: { supportsMessageThreads: false, forceAdaptiveThinking: true },
      },
      context,
      options,
    ),
};

/** Any server with the OpenAI chat completions API: local ones (Ollama, llama.cpp, LM Studio, vLLM) and remote ones (`habits.ts`). */
export function openAiCompatible(options: AdapterOptions): ProviderAdapter {
  return adapter(OPENAI, options);
}

/** OpenAI at `/v1/responses`, the form that GPT-6 Astra and GPT-6.1 Sol need for tools (OpenAI's guide), and other servers that have it. */
export function openAiResponses(options: AdapterOptions): ProviderAdapter {
  return adapter(RESPONSES, options);
}

/** Any server with the Anthropic messages API. */
export function anthropicCompatible(options: AdapterOptions): ProviderAdapter {
  return adapter(ANTHROPIC, options);
}

/** What a list says of the size of a model counts only when it can be one. */
const MOST_WINDOW = 100_000_000;
const isWindow = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MOST_WINDOW;

/**
 * No call of a tool and no sentence fits into less. When a conversation fills the window, the vendor client lowers the room for the answer
 * without a word, down to one token, and a server that takes such a request gives one letter back.
 */
const LEAST_FOR_ANSWER = 256;

function adapter(parts: DialectParts, options: AdapterOptions): ProviderAdapter {
  const base = endpointUrl(options.baseUrl);
  const baseUrl = base.href.replace(/\/$/, "");
  const now = options.now ?? Date.now;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const send = guardedFetch({
    providerId: options.id,
    baseUrl,
    dialectHeaders: parts.headers,
    ...(options.broker === undefined ? {} : { broker: options.broker }),
    ...(options.carrier === undefined ? {} : { carrier: options.carrier }),
    ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  function stream(request: ModelRequest): ModelAttempt {
    const reader = parts.reader();
    let http: HttpAnswer | null = null;
    let refused: { code: string; message: string } | null = null;
    let tooLarge = false;
    let admitted: Admitted | null = null;
    /** What pays for the request that has left, until the first piece of its answer. */
    let waiting: string | null = null;
    let stoodBefore: string | null = null;
    /** The body is ready and nothing has left yet. Only now its size is known, and so what it can cost. */
    const admit = async (written: unknown) => {
      // Every vendor client streams, and one of them says so only after this.
      const whole: Body = { ...(written as Body), stream: true };
      const finished = parts.finish(whole, request, options.id, base.hostname);
      const { body } = finished;
      const answer = answerIn(body);
      if (answer < Math.min(LEAST_FOR_ANSWER, request.maxOutputTokens)) {
        const { contextWindow } = request.model;
        const message = `the conversation leaves no room for an answer in the window of the model (${contextWindow} tokens)`;
        refused = { code: ERR_REQUEST_TOO_LARGE, message };
        throw new RuntimeError(ERR_REQUEST_TOO_LARGE, message);
      }
      stoodBefore = finished.stoodBefore ?? null;
      const picture = request.model.mostTokensPerPicture ?? null;
      admitted = await request.admit(weightOf(body, picture));
      if (admitted === null) throw new RuntimeError("ERR_NOT_RESERVED", "no budget is left");
      // The budget counts the least answer of the form (`room` in the runtime), so less than that is not a budget for this request.
      if (admitted.maxOutputTokens < parts.least)
        throw new RuntimeError(
          "ERR_NOT_RESERVED",
          `no budget is left for the least answer of this form, which is ${parts.least} tokens`,
        );
      return withAnswerOf(body, admitted.maxOutputTokens);
    };
    const watched: FetchFunction = async (input, init) => {
      try {
        // One reservation is for one request, also when a vendor client would like to ask again.
        const paid: Admitted | null = admitted;
        if (paid !== null) init?.signal?.throwIfAborted();
        admitted = null;
        if (paid === null)
          throw new RuntimeError("ERR_NOT_RESERVED", "no budget was taken for this request");
        waiting = paid.chargeId;
        const response = await send(input, init, paid.chargeId, request.key);
        return bounded(response, maxBytes, () => {
          tooLarge = true;
        });
      } catch (error) {
        // The SDK wraps this error and loses its code.
        if (error instanceof RuntimeError) refused = { code: error.code, message: error.message };
        throw error;
      }
    };
    const events = parts.open(request.model, options.id, baseUrl, request.context, {
      apiKey: NO_KEY,
      fetch: watched,
      signal: request.signal,
      maxTokens: request.maxOutputTokens,
      ...(request.effort === undefined || request.effort === "none"
        ? {}
        : { reasoning: request.effort }),
      // Always explicit: without a value pi-ai asks the environment.
      cacheRetention: request.cache ? "short" : "none",
      ...(request.cache && request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
      // One request is one attempt. The runtime counts attempts, so nobody else repeats them.
      maxRetries: 0,
      disableContinuation: true,
      identity: { attribution: null },
      onPayload: admit,
      onResponse: (answer) => {
        http = {
          ...{ status: answer.status, retryAfterMs: retryAfterMs(answer.headers, now()) },
          ...(saysFinal(answer.headers) ? { isFinal: true } : {}),
        };
      },
      onProviderStreamEvent: (event) => {
        if (waiting !== null) void options.onBegun?.(waiting);
        waiting = null;
        reader.read(event);
      },
    });
    return {
      events,
      wire: () => reader.report(tooLarge),
      http: () => http,
      stoodBefore: () => stoodBefore,
      // Budget that is still here at the end was for a request that a stop has kept from leaving.
      refused: () =>
        refused ??
        (admitted !== null && request.signal.aborted
          ? { code: "ERR_NOT_SENT", message: "it was stopped before the request left" }
          : null),
    };
  }

  async function listModels(
    signal: AbortSignal,
    chargeId?: string,
    reads?: (id: string, contextWindow: number) => void,
    key?: string,
  ): Promise<readonly string[]> {
    const url = `${baseUrl}/${parts.modelsPath}`;
    const response = await send(url, { signal }, chargeId ?? null, key);
    if (!response.ok) {
      throw new RuntimeError("ERR_PROVIDER_STATUS", `the model list answered ${response.status}`);
    }
    const body = await bounded(response, MAX_MODEL_LIST_BYTES, () => undefined).text();
    const parsed = parseStrict(body);
    const data =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed.data : null;
    if (!Array.isArray(data)) {
      throw new RuntimeError("ERR_PROVIDER_ANSWER", "the model list has no list `data`");
    }
    return data.flatMap((item) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
      const { id, max_model_len, context_length } = item;
      if (typeof id !== "string") return [];
      const window = [max_model_len, context_length].find(isWindow);
      if (window !== undefined) reads?.(id, window);
      return [id];
    });
  }

  return {
    id: options.id,
    dialects: [parts.dialect],
    local: isLoopback(base.hostname),
    toolCallSignal: parts.toolCallSignal,
    usageDialect: parts.usageDialect,
    ...(options.keys === undefined ? {} : { keys: options.keys }),
    model: (id) => options.models.find((model) => model.id === id) ?? null,
    listModels,
    stream,
  };
}

/** The response, cut with an error when its body grows over the limit. A line without an end cannot fill the memory. */
function bounded(response: Response, maxBytes: number, onTooLarge: () => void): Response {
  if (response.body === null) return response;
  let seen = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(piece, controller) {
      seen += piece.byteLength;
      if (seen > maxBytes) {
        onTooLarge();
        controller.error(
          new RuntimeError("ERR_ANSWER_TOO_LARGE", `the response is larger than ${maxBytes} bytes`),
        );
        return;
      }
      controller.enqueue(piece);
    },
  });
  return new Response(response.body.pipeThrough(counter), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
