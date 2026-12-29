/**
 * What the servers behind the OpenAI form want to be told differently (plan H8). The form has one name and no owner: OpenAI has added
 * members that others refuse, and Google one that no other server reads. The address says which server it is, so nobody has to configure it.
 * Each row was read on 2026-12-26 where the line beside it says. Azure has none: it serves the models of OpenAI, and takes what they take.
 */
import type { Model, TranscriptContext } from "@earendil-works/pi-ai";
import type { Body } from "./weight.ts";

type Compat = NonNullable<Model<"openai-completions">["compat"]>;

export interface Habits {
  /** The name under which the server reads the longest answer. Under a name that it does not read there is no limit. */
  readonly limit: "max_tokens" | "max_completion_tokens";
  /** It would keep the conversation, and it can be told not to. */
  readonly keepsConversations: boolean;
  /** It may be told which conversation this is, so that it finds its cache again. */
  readonly takesCacheKey: boolean;
  /** Models of these makers keep a prefix in the cache only where a mark says so. */
  readonly marksCacheFor: readonly string[];
  /** It signs each call and refuses the next request without the signature. */
  readonly signsCalls: boolean;
}

/**
 * Every server that no row names, those of this computer too. `max_tokens` is the name that all of them read: Ollama and vLLM beside the
 * newer one, LM Studio alone.
 */
const PLAIN: Habits = {
  limit: "max_tokens",
  keepsConversations: false,
  takesCacheKey: true,
  marksCacheFor: [],
  signsCalls: false,
};

/** Its own client says that `max_tokens` is "not compatible" with the models that think (openai-node, `completions.ts`). */
const OPENAI: Habits = {
  ...PLAIN,
  limit: "max_completion_tokens",
  keepsConversations: true,
};

const ROWS: readonly (readonly [host: RegExp, habits: Habits])[] = [
  [/^api\.openai\.com$/, OPENAI],
  [/\.openai\.azure\.com$/, OPENAI],
  // https://ai.google.dev/gemini-api/docs/openai and /thought-signatures. That each call needs its signature stands there, and where it
  // stands in this form does not: no page that was read shows `extra_content.google.thought_signature`, and no real answer was seen.
  [/^generativelanguage\.googleapis\.com$/, { ...PLAIN, takesCacheKey: false, signsCalls: true }],
  // https://openrouter.ai/docs/api-reference/overview and /docs/guides/best-practices/prompt-caching
  [/^openrouter\.ai$/, { ...PLAIN, marksCacheFor: ["anthropic/", "~anthropic/"] }],
];

export const habitsOf = (hostname: string): Habits =>
  ROWS.find(([host]) => host.test(hostname.toLowerCase()))?.[1] ?? PLAIN;

/** The same in the words of pi-ai. */
export function compatOf(habits: Habits, modelId: string): Compat {
  const isMarked = habits.marksCacheFor.some((maker) => modelId.startsWith(maker));
  return {
    maxTokensField: habits.limit,
    supportsStore: habits.keepsConversations,
    // Every server reads `system`, and many of this computer no other name for it.
    supportsDeveloperRole: false,
    promptCacheKeyMode: habits.takesCacheKey ? "enabled" : "disabled",
    ...(isMarked ? { cacheControlFormat: "anthropic" as const } : {}),
  };
}

/** What Google takes in the place of a signature for a call that its model has not made, or not in this form. */
export const NOT_SIGNED = "skip_thought_signature_validator";

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Answers that broke off. The vendor client leaves them out of the body. */
const BROKEN: readonly string[] = ["error", "aborted"];

/**
 * The body with the signature of each call at the call. Of the calls of one answer only the first has one. An answer of this model goes
 * back as it came, with or without; the calls of another model get the words that stand for "nobody has signed this".
 *
 * The place of a call says which one it is, and not its ID: a server may give the same ID to the calls of two answers, and the vendor
 * client may have written the ID of a call of another model anew.
 */
export function withSignatures(
  body: Body,
  context: TranscriptContext,
  mine: { readonly provider: string; readonly model: string },
): Body {
  const answers = context.messages.flatMap((message) => {
    if (message.role !== "assistant" || BROKEN.includes(message.stopReason)) return [];
    const calls = message.content.filter((part) => part.type === "toolCall");
    const isMine = message.provider === mine.provider && message.model === mine.model;
    const signatures = calls.map(({ thoughtSignature }, at) =>
      isMine ? thoughtSignature : at === 0 ? NOT_SIGNED : undefined,
    );
    return calls.length === 0 ? [] : [signatures];
  });
  const messages = listOf(body.messages).map((message) => {
    if (!isFields(message) || !Array.isArray(message.tool_calls)) return message;
    const signatures = answers.shift() ?? [];
    const sign = (call: unknown, at: number): unknown =>
      !isFields(call) || signatures[at] === undefined
        ? call
        : { ...call, extra_content: { google: { thought_signature: signatures[at] } } };
    return { ...message, tool_calls: message.tool_calls.map(sign) };
  });
  return { ...body, messages };
}
