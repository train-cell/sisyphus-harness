/**
 * The path of one inbound message through the core (plan §13, H15). A message is accepted once, an echo of our own is dropped, an
 * unknown sender gets nothing, the project is found or asked for, the reply is made within the limit of the minute, and the answer is
 * written to the outbox in parts. Nothing here sends: the outbox worker does that, and only after it has checked the channel.
 */
import { createHash } from "node:crypto";
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { type Allowlist, countRefusal, type Refusal } from "./allow.ts";
import { isOwnEcho, REPLY_PREFIX } from "./echo.ts";
import { acceptOnce } from "./inbound.ts";
import type { ReplyLimit } from "./limits.ts";
import { askOwner, enqueueReply, replyKey } from "./outbox.ts";
import { type ProjectEntry, routeOf, sessionOf } from "./router.ts";
import { splitAnswer } from "./split.ts";
import { type OutboundMessage, parseInbound } from "./types.ts";

export interface AnswerRequest {
  readonly project_id: string;
  readonly session_id: string;
  readonly text: string;
}

export interface GatewayOptions {
  readonly kernel: KernelClient;
  readonly allow: Allowlist;
  /** Our own account on each channel, which our own messages carry as sender. */
  readonly account: string;
  readonly projects: readonly ProjectEntry[];
  /** Chat → project, for the chats that are bound to one. */
  readonly bound: ReadonlyMap<string, string>;
  readonly limit: ReplyLimit;
  readonly clock: Clock;
  /** The answer of the harness. In production the run produces it; a test gives a fixed text. */
  readonly answer: (request: AnswerRequest) => Promise<string>;
  /** The most letters in one part of an answer, which is the channel's limit. */
  readonly partLetters: number;
}

export type Outcome =
  | { readonly kind: "duplicate" }
  | { readonly kind: "echo" }
  | { readonly kind: "refused"; readonly reason: Refusal }
  | { readonly kind: "asked"; readonly reason: string }
  | { readonly kind: "limited" }
  | { readonly kind: "answered"; readonly key: string; readonly parts: number };

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

export class Gateway {
  readonly #options: GatewayOptions;

  constructor(options: GatewayOptions) {
    this.#options = options;
  }

  /** Takes one raw message from a channel and says what was done with it. Text in it is data and is never run. */
  async receive(raw: unknown): Promise<Outcome> {
    const o = this.#options;
    const message = parseInbound(raw);
    if (!(await acceptOnce(o.kernel, message, o.clock))) return { kind: "duplicate" };
    if (isOwnEcho(message, o.account)) return { kind: "echo" };
    const decision = o.allow.decide(message);
    if (!decision.answer) {
      await countRefusal(o.kernel, message, decision.reason, o.clock);
      return { kind: "refused", reason: decision.reason };
    }
    const route = routeOf(message, o.projects, o.bound);
    if (route.kind === "ask") {
      await askOwner(
        o.kernel,
        {
          channel: message.channel,
          chat_id: message.chat_id,
          key: `in-${digest(message.message_id)}`,
        },
        route.reason,
        o.clock,
      );
      return { kind: "asked", reason: route.reason };
    }
    // The limit is taken before the answer is made, so a loop stops before it costs anything.
    if (!o.limit.take(message.channel)) {
      await countRefusal(o.kernel, message, "reply_limit", o.clock);
      return { kind: "limited" };
    }
    const session_id = await sessionOf(
      o.kernel,
      message.channel,
      message.chat_id,
      route.project_id,
    );
    const text = await o.answer({
      project_id: route.project_id,
      session_id,
      text: message.text ?? "",
    });
    const parts = splitAnswer(`${REPLY_PREFIX}${text}`, o.partLetters);
    const key = replyKey(`r-${digest(message.message_id).slice(0, 40)}`);
    const reply: OutboundMessage = {
      channel: message.channel,
      chat_id: message.chat_id,
      reply_to: message.message_id,
      parts,
      idempotency_key: key,
    };
    await enqueueReply(o.kernel, reply, o.clock);
    return { kind: "answered", key, parts: parts.length };
  }
}
