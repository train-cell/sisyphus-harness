/**
 * Thinking that a provider wants back (plan H8, §7.3). A model signs it, and models of today refuse a whole conversation, some of them always
 * and some only at times, when a piece of thinking comes back behind other instructions, other tools or other messages than those it was made
 * for: after a conversation was made shorter, or in the next task of it, when that one has other instructions
 * (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks, read on 2026-12-28). So each piece remembers what stood before it, and it goes back only behind the same. Without it the answer is still valid.
 */
import { createHash } from "node:crypto";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { Body } from "./weight.ts";

type Thinking = Extract<AssistantMessage["content"][number], { type: "thinking" }>;
/** Stands in the record beside the signature. A record of an older program has none, and then nobody knows where the thinking belongs. */
type Bound = Thinking & { readonly stoodBefore?: string };

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The answer with the name of what stood before it at each piece of its thinking. */
export function boundTo(message: AssistantMessage, stoodBefore: string | null): AssistantMessage {
  if (stoodBefore === null) return message;
  const content = message.content.map((part) =>
    part.type === "thinking" ? { ...part, stoodBefore } : part,
  );
  return { ...message, content };
}

/** The signature of each piece of thinking, with the name of what stood before it. */
export const signaturesOf = (messages: readonly Message[]): [string, string | undefined][] =>
  messages.flatMap((message) =>
    message.role !== "assistant"
      ? []
      : message.content.flatMap((part): [string, string | undefined][] =>
          part.type === "thinking" && part.thinkingSignature
            ? [[part.thinkingSignature, (part as Bound).stoodBefore]]
            : [],
        ),
  );

/** The names of all signed thinking in a conversation. */
export const signedIn = (messages: readonly Message[]): string[] =>
  signaturesOf(messages).map(([signature]) => signature);

/** The conversation without the thinking that a provider has refused. */
export function without(messages: readonly Message[], refused: ReadonlySet<string>): Message[] {
  if (refused.size === 0) return [...messages];
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    const content = message.content.filter(
      (part) => part.type !== "thinking" || !refused.has(part.thinkingSignature ?? ""),
    );
    return content.length === message.content.length ? message : { ...message, content };
  });
}

/**
 * The marks for the cache wander from request to request, and they are no part of what the model reads. A tool can have a member with the
 * same name, which is one.
 */
const plain = (value: unknown): string =>
  JSON.stringify(value, (name, inner) =>
    name === "cache_control" && isFields(inner) && inner.type === "ephemeral" ? undefined : inner,
  ) ?? "";

const signatureIn = (block: unknown): string | null => {
  if (!isFields(block)) return null;
  if (block.type === "redacted_thinking") return typeof block.data === "string" ? block.data : "";
  if (block.type !== "thinking") return null;
  return typeof block.signature === "string" ? block.signature : "";
};

export interface Tied {
  readonly body: Body;
  /** The name of all that the model reads before it answers this request. */
  readonly stoodBefore: string;
}

/**
 * A body in the form of Anthropic with only the thinking that stands where it was made. A piece that is left out leaves no gap: the ones
 * after it remember which thinking the model had before them, so they are the same only when that is the same too.
 */
export function withBoundThinking(body: Body, conversation: readonly Message[]): Tied {
  const made = new Map(signaturesOf(conversation));
  const read = createHash("sha256");
  const add = (value: unknown) => read.update(`${plain(value)}\n`);
  const now = () => read.copy().digest("hex");
  add([body.system ?? null, body.tools ?? null]);
  const messages: unknown[] = [];
  for (const message of Array.isArray(body.messages) ? (body.messages as unknown[]) : []) {
    if (!isFields(message)) continue;
    const { role, content } = message;
    // A text and a list with this text are the same to the model. Which one it is depends on the mark for the cache.
    const blocks = Array.isArray(content) ? content : [{ type: "text", text: content }];
    const signatures = blocks.flatMap((block) => signatureIn(block) ?? []);
    const others = blocks.filter((block) => signatureIn(block) === null);
    // Without a signature nobody can bind it. The vendor client makes words of the answer of thinking that has none.
    const isKept = signatures.every((one) => one === "" || made.get(one) === now());
    if (isKept) add(signatures);
    const kept = isKept ? blocks : others;
    if (kept.length === 0) continue;
    add([role, others]);
    messages.push(isKept ? message : { ...message, content: kept });
  }
  return { body: { ...body, messages }, stoodBefore: now() };
}
