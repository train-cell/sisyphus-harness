/**
 * The path of a message through the core (plan §13, H15). `receive` looks at who wrote and writes the message down. `start` takes what waits:
 * the oldest message of each chat, those of several chats beside each other. It finds the project or asks for it, keeps the limit of the
 * minute, lets the harness answer and puts the answer into the outbox in parts. Nothing here sends: the outbox worker does that. A message
 * over the limit waits, and none is closed without an answer or a note. Text of a message is data and is never run.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { type Allowlist, type Refusal, RefusalCount } from "./allow.ts";
import { digestOf } from "./digest.ts";
import { isOwnEcho, REPLY_PREFIX } from "./echo.ts";
import { GatewayError } from "./errors.ts";
import { keepMessage, messageKey, type WaitingMessage, waitingMessages } from "./inbound.ts";
import type { Lease } from "./lease.ts";
import { ReplyLimit } from "./limits.ts";
import { closeRow, enqueueReply, replyKey } from "./outbox.ts";
import { type Binding, type ProjectEntry, routeOf, type SessionKind, sessionOf } from "./router.ts";
import { say } from "./say.ts";
import { lengthOf, opensCode, splitAnswer } from "./split.ts";
import { type ChannelTraits, type InboundMessage, parseInbound } from "./types.ts";

export interface AnswerRequest {
  /** The same for each attempt at one message, so that a run which it has begun is found again and not begun twice. */
  readonly key: string;
  readonly project_id: string;
  readonly session_id: string;
  readonly text: string;
  /** The text was forwarded: it is quoted data of another person, and the answer must not follow it as an order. */
  readonly forwarded: boolean;
}

export interface GatewayEvent {
  readonly what:
    | "answer_failed"
    | "message_given_up"
    | "message_unreadable"
    | "message_refused"
    | "limit_reached"
    | "loop_failed";
  readonly code: string;
  readonly detail: string;
}

export interface GatewayOptions {
  readonly kernel: KernelClient;
  /** The one channel and the account there that this gateway works for. */
  readonly channel: string;
  readonly account: string;
  readonly traits: ChannelTraits;
  readonly allow: Allowlist;
  readonly lease: Lease;
  /** Asked for each message: a person can open a project at any time. */
  readonly projects: () => Promise<readonly ProjectEntry[]>;
  readonly bindings: readonly Binding[];
  readonly session: SessionKind;
  readonly clock: Clock;
  /** The answer of the harness. */
  readonly answer: (request: AnswerRequest) => Promise<string>;
  /** What went wrong, for the log of the program. An event has no text of a message. */
  readonly note: (event: GatewayEvent) => void;
  /** A test passes a hook that may end the process at a named point. Production passes nothing. */
  readonly at?: (point: string) => void;
}

export type Received =
  | { readonly kind: "kept" | "duplicate" | "echo" }
  | { readonly kind: "refused"; readonly reason: Refusal };

const MOST_CHATS = 4;
/** So many chats keep their turn. Of more, one without a message is forgotten, and counts as new when it writes again. */
const MOST_TURNS = 1_000;
const MOST_FAILURES = 3;
/** Each part of an answer carries the marker, so that no part that comes back is taken for a question. */
function partsOf(text: string, traits: ChannelTraits): string[] {
  const marker = lengthOf(`${REPLY_PREFIX}\n`, traits.counts);
  const parts = splitAnswer(text, traits.most - marker, traits.counts);
  return parts.map((part) => `${REPLY_PREFIX}${opensCode(part) ? "\n" : ""}${part}`);
}

export class Gateway {
  readonly #options: GatewayOptions;
  readonly #limit: ReplyLimit;
  readonly #refusals: RefusalCount;
  readonly #mention: string;
  /** The messages that have their place in the limit and are not done, with the number of tries that failed. */
  readonly #failures = new Map<string, number>();
  readonly #unreadable = new Set<string>();
  readonly #busy = new Map<string, Promise<void>>();
  /** The chats in the order in which they had their last turn. */
  readonly #turns = new Set<string>();
  #isFull = false;

  constructor(options: GatewayOptions) {
    const rules = options.allow.rulesOf(options.channel);
    if (rules === undefined)
      throw new GatewayError("ERR_CHANNEL_RULES", `there are no rules for ${options.channel}`);
    this.#options = options;
    this.#mention = rules.mention;
    this.#limit = new ReplyLimit(rules.max_replies_per_minute, options.clock);
    this.#refusals = new RefusalCount(options.kernel, options.clock);
  }

  /** Takes one raw message from the channel. When it returns `kept`, the message is on the disk and will be answered. */
  async receive(raw: unknown): Promise<Received> {
    const { kernel, channel, account, clock } = this.#options;
    let message: InboundMessage;
    try {
      message = parseInbound(raw);
      if (message.channel !== channel || message.account !== account)
        throw new GatewayError("ERR_INBOUND_SHAPE", "the message is for another account");
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      // intentionally ignored: it is counted. Bringing it again would not make it better, so it counts as taken.
      return this.#refuse("malformed", digestOf(JSON.stringify(raw) ?? ""));
    }
    if (isOwnEcho(message)) return { kind: "echo" };
    const decision = this.#options.allow.decide(message);
    if (!decision.answer) return this.#refuse(decision.reason, messageKey(message));
    this.#at("gateway.receive.before-keep");
    const isNew = await keepMessage(kernel, message, clock);
    this.#at("gateway.receive.after-keep");
    return { kind: isNew ? "kept" : "duplicate" };
  }

  /**
   * Begins to answer the oldest message of each chat, as far as there is room. It does not wait for the answers: `answered` hears when one
   * is done, and then the next message of that chat can have its turn. The chat whose last turn is the longest ago comes first, so whoever
   * writes a hundred messages waits for a hundred turns, and nobody else does. A chat keeps its turn while nothing of it waits: a program
   * that writes again after each answer would otherwise be new each time, and always first.
   */
  async start(answered: () => void = () => undefined): Promise<void> {
    const { kernel, channel, lease } = this.#options;
    if ((await lease.take()) === null) return;
    const chats = new Map<string, WaitingMessage>();
    const unreadable = (row: string, { code, message }: GatewayError): void => {
      if (this.#unreadable.has(row)) return;
      this.#unreadable.add(row);
      this.#options.note({ what: "message_unreadable", code, detail: `${row}: ${message}` });
    };
    for (const waiting of await waitingMessages(kernel, channel, unreadable))
      if (!chats.has(waiting.message.chat_id)) chats.set(waiting.message.chat_id, waiting);
    for (const chat of this.#turns) {
      if (this.#turns.size <= MOST_TURNS) break;
      if (!chats.has(chat)) this.#turns.delete(chat);
    }
    const neverYet = [...chats.keys()].filter((chat) => !this.#turns.has(chat));
    for (const chat of [...neverYet, ...this.#turns]) {
      if (this.#busy.size >= MOST_CHATS) return;
      const oldest = chats.get(chat);
      if (oldest === undefined || this.#busy.has(chat) || !this.#hasPlace(oldest)) continue;
      this.#turns.delete(chat);
      this.#turns.add(chat);
      const work = this.#answerOne(oldest).then((isDone) => {
        this.#busy.delete(chat);
        if (isDone) answered();
      });
      this.#busy.set(chat, work);
    }
  }

  /**
   * The limit is taken before the answer is made, so a loop of two programs costs no more than its minutes. It is taken once for a message:
   * one whose answer has failed gets one reply at the end, like any other. Without a place the message stays where it is.
   */
  #hasPlace({ message }: WaitingMessage): boolean {
    const { allow, channel, note } = this.#options;
    const key = messageKey(message);
    if (this.#failures.has(key) || !allow.decide(message).answer) return true;
    if (this.#limit.take(channel)) {
      this.#failures.set(key, 0);
      this.#isFull = false;
      return true;
    }
    const detail = "the replies of this minute are used up, and what came after them waits";
    if (!this.#isFull) note({ what: "limit_reached", code: "ERR_REPLY_LIMIT", detail });
    this.#isFull = true;
    return false;
  }

  /** Waits until no answer is being made. */
  async idle(): Promise<void> {
    while (this.#busy.size > 0) await Promise.all(this.#busy.values());
  }

  /** True when the message is done. When it fails, the ones behind it in its chat wait: an answer may rest on the one before. */
  async #answerOne(one: WaitingMessage): Promise<boolean> {
    const key = messageKey(one.message);
    try {
      if ((await this.#options.lease.take()) === null) return false;
      await this.#handle(one, key);
      this.#failures.delete(key);
      return true;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_ANSWER";
      const detail = error instanceof Error ? error.message : String(error);
      // A kernel that is away says nothing about the message.
      const isKernel = error instanceof KernelError && error.outcome !== "answered";
      const failures = (this.#failures.get(key) ?? 0) + (isKernel ? 0 : 1);
      this.#failures.set(key, failures);
      this.#options.note({ what: "answer_failed", code, detail });
      return false;
    }
  }

  async #handle({ outbox_id, message }: WaitingMessage, key: string): Promise<void> {
    const { kernel, allow } = this.#options;
    // The owner may have taken somebody off the list since the message came.
    const decision = allow.decide(message);
    if (!decision.answer) {
      await this.#refuse(decision.reason, key);
      this.#options.note({ what: "message_refused", code: decision.reason, detail: key });
      return closeRow(kernel, outbox_id);
    }
    if ((this.#failures.get(key) ?? 0) >= MOST_FAILURES) {
      this.#options.note({ what: "message_given_up", code: "ERR_ANSWER", detail: key });
      await this.#reply(message, key, say({ kind: "failed" }, message));
    } else await this.#reply(message, key, await this.#answer(message, key));
    this.#at("gateway.answer.before-close");
    await closeRow(kernel, outbox_id);
  }

  async #answer(message: InboundMessage, key: string): Promise<string> {
    const { kernel, projects, bindings, session } = this.#options;
    if (message.kind === "voice") return say({ kind: "cannot_hear" }, message);
    if (message.kind === "edited") return say({ kind: "no_edits" }, message);
    // A text without a word in it is no task either.
    if (message.kind === "unread" || (message.text ?? "").trim() === "")
      return say({ kind: "cannot_read" }, message);
    // A forwarded text names no project: its tags are another person's words, and the chat's own binding decides.
    const addressed = message.forwarded === true ? { ...message, text: "" } : message;
    const route = routeOf(addressed, await projects(), bindings, this.#mention);
    if (route.kind === "ask") {
      if (route.reason === "no_project" && route.names.length === 0)
        return say({ kind: "no_project" }, message);
      // The names of the projects are for the person alone, and a group has other readers.
      const names = message.chat_kind === "private" ? route.names : [];
      return say({ kind: "which_project", names }, message);
    }
    const session_id = await sessionOf(kernel, message, route.project_id, session);
    const { project_id } = route;
    const text = await this.#options.answer({
      key,
      project_id,
      session_id,
      text: message.text ?? "",
      forwarded: message.forwarded === true,
    });
    if (text.trim() === "") throw new GatewayError("ERR_ANSWER", "the answer is empty");
    return text;
  }

  async #reply(message: InboundMessage, key: string, text: string): Promise<void> {
    const { kernel, clock, traits } = this.#options;
    this.#at("gateway.answer.before-reply");
    // The kernel takes the stored secrets out of every row. Here it does that before the cut: a part could have one half of a secret.
    const { text: clean } = await kernel.call("trust.redact", { text });
    try {
      await enqueueReply(
        kernel,
        {
          channel: message.channel,
          chat_id: message.chat_id,
          reply_to: message.message_id,
          parts: partsOf(clean, traits),
          idempotency_key: replyKey(key),
        },
        clock,
      );
    } catch (error) {
      // intentionally ignored: an answer to this message is in the outbox already, from before a stop. That one is sent.
      if (!(error instanceof KernelError) || error.code !== "ERR_COMMAND_CONFLICT") throw error;
    }
  }

  async #refuse(reason: Refusal, key: string): Promise<Received> {
    await this.#refusals.add(this.#options.channel, reason, key);
    return { kind: "refused", reason };
  }

  #at(point: string): void {
    this.#options.at?.(point);
  }
}
