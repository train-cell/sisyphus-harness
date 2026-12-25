/**
 * The WhatsApp channel of the program (plan §13, H15, M6.4 brief). It is off until the owner switches it on, it runs only in the mock mode,
 * and it speaks only to a channel on this computer. Its messages go through the core: the core writes each message down, decides who may be
 * answered, keeps the limit of replies per minute and sends each reply through the durable outbox. The commands of H15 are the one part
 * that the core does not route: they need no project, so they are answered here, with the same durable steps.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { Allowlist, checkRules } from "../core/allow.ts";
import { type RunningChannel, startChannel } from "../core/channel.ts";
import { isOwnEcho, REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import { type AnswerRequest, Gateway, type GatewayEvent } from "../core/gateway.ts";
import { messageKey } from "../core/inbound.ts";
import { Lease } from "../core/lease.ts";
import { ReplyLimit } from "../core/limits.ts";
import { MockTransport } from "../core/mock-transport.ts";
import { gatewayModeOf } from "../core/mode.ts";
import { enqueueReply, replyKey } from "../core/outbox.ts";
import { type Binding, type ProjectEntry, routeOf } from "../core/router.ts";
import { lengthOf, opensCode, splitAnswer } from "../core/split.ts";
import { isOn } from "../core/switch.ts";
import {
  type ChannelTraits,
  type ChannelTransport,
  type DeliveryResult,
  type InboundMessage,
  type LookupResult,
  type OutboundMessage,
  parseInbound,
} from "../core/types.ts";
import { OutboxWorker } from "../core/worker.ts";
import { answerCommand } from "./answer.ts";
import { answerCard, CardBook, sendNewCards } from "./approvals.ts";
import { type Command, commandOf } from "./commands.ts";
import { canAnswerHere, resolveWithDevice } from "./device.ts";
import { canonicalId } from "./identity.ts";
import { WHATSAPP_FLAG } from "./loader.ts";
import type { MemoryPort } from "./memory.ts";
import { ensurePluginFolder } from "./paths.ts";
import { languageOf, say } from "./words.ts";

/** The name of this channel in the outbox, the lock and the rules. */
export const CHANNEL = "whatsapp";
/** What WhatsApp takes in one message, as the channel counts it: characters, and at most this many. */
export const TRAITS: ChannelTraits = { counts: "characters", most: 4_000, settle_ms: 60_000 };

export interface WhatsAppOptions {
  readonly kernel: KernelClient;
  /** The home of the program. The folder of the plugin is made below it. */
  readonly appHome: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly clock: Clock;
  /** The channel on this computer, for example `http://127.0.0.1:4100`. Any other address is refused. */
  readonly url: string;
  /** The account of the harness on WhatsApp, in any spelling that `canonicalId` takes. */
  readonly account: string;
  /** The owner's own chat with the account. The cards of the kernel's questions go there, and nowhere else. */
  readonly ownerChat: string;
  /** The owner's rules, as the owner wrote them: the senders, the groups, the mention and the limit. */
  readonly rules: unknown;
  /** Owner-written aliases for `@lid` identifiers, as `lid:NUMBER` to the phone number of the person. */
  readonly aliases?: ReadonlyMap<string, string>;
  /** Free text: a task. The product gives it a run; this build has none, so the core says so. */
  readonly answer: (request: AnswerRequest) => Promise<string>;
  readonly projects?: () => Promise<readonly ProjectEntry[]>;
  readonly bindings?: readonly Binding[];
  /** The memory program, when one runs. Without it the memory commands say that they are not connected. */
  readonly memory?: MemoryPort;
  readonly note: (event: GatewayEvent) => void;
  /** The pause between two looks at what waits. A test makes it short. */
  readonly pauseMs?: number;
}

/** The commands that only the owner may give, from the owner's own chat (the cards: from the owner's account). */
const OWNER_ONLY: ReadonlySet<Command["kind"]> = new Set([
  "recall",
  "remember",
  "diff",
  "approve",
  "reject",
  "rollback",
  "away",
  "screenshot",
]);

/** A bare short code, as on a card: the owner typed the code and nothing else. It is never an answer on its own. */
const CODE_ALONE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export type WhatsAppChannel = RunningChannel;

/** Each part of a reply carries the own marker, so that its echo is known. The split keeps each part within what WhatsApp takes. */
function partsOf(text: string): string[] {
  const marker = lengthOf(`${REPLY_PREFIX}\n`, TRAITS.counts);
  const parts = splitAnswer(text, TRAITS.most - marker, TRAITS.counts);
  return parts.map((part) => `${REPLY_PREFIX}${opensCode(part) ? "\n" : ""}${part}`);
}

/** The rules as the core takes them: each ID in its one spelling, so the owner's list and the messages compare equal. */
function canonicalRules(rules: unknown, aliases: ReadonlyMap<string, string>): unknown {
  if (rules === null || typeof rules !== "object" || Array.isArray(rules)) return rules;
  const spelled = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    return list.map((id) => {
      const canonical = typeof id === "string" ? canonicalId(id, aliases) : undefined;
      if (canonical === undefined)
        throw new GatewayError("ERR_CHANNEL_RULES", "an ID of the rules is not a WhatsApp ID");
      return canonical;
    });
  };
  const object = rules as Record<string, unknown>;
  return {
    ...object,
    allowed_senders: spelled(object.allowed_senders),
    allowed_groups: spelled(object.allowed_groups),
  };
}

/** A message with its IDs in one spelling. An ID that is no WhatsApp ID is left as it came: the rules then refuse it. */
function spelledAs(raw: unknown, aliases: ReadonlyMap<string, string>): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const object = raw as Record<string, unknown>;
  const spell = (value: unknown): unknown => {
    const canonical = typeof value === "string" ? canonicalId(value, aliases) : undefined;
    return canonical ?? value;
  };
  return {
    ...object,
    account: spell(object.account),
    sender_id: spell(object.sender_id),
    chat_id: spell(object.chat_id),
  };
}

/**
 * The transport of the channel with the commands in front. Each message gets its IDs in one spelling first. A message that is a command of
 * the owner is answered here; any other message goes to the core. A command that cannot be answered yet throws: the transport then brings it
 * again, in its own order.
 */
class CommandTransport implements ChannelTransport {
  readonly #inner: MockTransport;
  readonly #spell: (raw: unknown) => unknown;
  readonly #answer: (message: unknown) => Promise<boolean>;

  constructor(
    inner: MockTransport,
    spell: (raw: unknown) => unknown,
    answer: (message: unknown) => Promise<boolean>,
  ) {
    this.#inner = inner;
    this.#spell = spell;
    this.#answer = answer;
  }

  get traits(): ChannelTraits {
    return this.#inner.traits;
  }
  connect(): Promise<void> {
    return this.#inner.connect();
  }
  close(): Promise<void> {
    return this.#inner.close();
  }
  send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
    return this.#inner.send(message, index);
  }
  lookup(key: string): Promise<LookupResult> {
    return this.#inner.lookup(key);
  }
  onMessage(handler: (message: InboundMessage) => unknown): void {
    this.#inner.onMessage(async (raw) => {
      const spelled = this.#spell(raw);
      if (await this.#answer(spelled)) return undefined;
      return handler(spelled as InboundMessage);
    });
  }
}

const codeOf = (error: unknown): string =>
  error instanceof KernelError || error instanceof GatewayError ? error.code : "ERR_UNKNOWN";
const detailOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Starts the channel. Throws when it is off, when the mode is not the mock mode, or when the channel is not on this computer. */
export async function startWhatsapp(options: WhatsAppOptions): Promise<WhatsAppChannel> {
  const { kernel, appHome, clock, note } = options;
  gatewayModeOf(options.env);
  if (!(await isOn(kernel, WHATSAPP_FLAG)))
    throw new GatewayError("ERR_WHATSAPP_OFF", "the WhatsApp channel is off");
  ensurePluginFolder(appHome);
  const aliases = options.aliases ?? new Map<string, string>();
  const account = canonicalId(options.account, aliases) ?? options.account;
  const ownerChat = canonicalId(options.ownerChat, aliases) ?? options.ownerChat;
  const rules = checkRules(CHANNEL, canonicalRules(options.rules, aliases));
  const allow = new Allowlist({ [CHANNEL]: rules });
  const limit = new ReplyLimit(rules.max_replies_per_minute, clock);
  const book = CardBook.open(appHome);
  const transport = new MockTransport({
    url: options.url,
    timeoutMs: 5_000,
    pollMs: 200,
    traits: TRAITS,
  });
  const lease = (): Lease => new Lease({ kernel, channel: CHANNEL, owner: "whatsapp-channel" });
  const gateway = new Gateway({
    kernel,
    channel: CHANNEL,
    account,
    traits: TRAITS,
    allow,
    lease: lease(),
    projects: options.projects ?? (async () => []),
    bindings: options.bindings ?? [],
    session: { surface: "whatsapp", mode: "ask", model_profile: "default" },
    clock,
    answer: options.answer,
    note,
  });
  const worker = new OutboxWorker({ kernel, transport, channel: CHANNEL, lease: lease(), clock });
  let isFull = false;

  // The cards of the open questions. One sweep runs at a time, so that a card is made once even when two sweeps meet.
  let sweeping: Promise<void> = Promise.resolve();
  const sweep = (): Promise<void> => {
    sweeping = sweeping.then(async () => {
      try {
        await sendNewCards(kernel, book, ownerChat, CHANNEL, clock, canAnswerHere(appHome));
      } catch (error) {
        note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      }
    });
    return sweeping;
  };

  /** The owner's commands: a card is answered only from the owner's own account; a setting only from the owner's own chat. */
  const answerFor = async (
    message: InboundMessage,
    command: Command,
    language: ReturnType<typeof languageOf>,
  ): Promise<string> => {
    const isOwnersChat = message.chat_id === ownerChat && message.sender_id === ownerChat;
    const isCard =
      command.kind === "diff" || command.kind === "approve" || command.kind === "reject";
    if (OWNER_ONLY.has(command.kind) && (isCard ? message.sender_id !== ownerChat : !isOwnersChat))
      return Promise.resolve(say("refused_owner_only", language));
    if (isCard)
      return answerCard(kernel, book, message, command, language, clock, (params) =>
        resolveWithDevice(appHome, params),
      );
    if (command.kind !== "recall" && command.kind !== "remember")
      return answerCommand(kernel, language, command);
    // The memory of a chat is the memory of the project that the chat is bound to, or of the only project there is.
    const route = routeOf(
      { ...message, text: "" },
      await (options.projects ?? (async () => []))(),
      options.bindings ?? [],
    );
    const memory =
      options.memory === undefined
        ? undefined
        : { port: options.memory, project: route.kind === "route" ? route.project_id : undefined };
    return answerCommand(kernel, language, command, memory);
  };

  /** Answers one command of the owner. False when the message is not one for this function, and the core takes it. */
  const answerCommandOf = async (spelled: unknown): Promise<boolean> => {
    let message: InboundMessage;
    try {
      message = parseInbound(spelled);
    } catch (error) {
      // A message that cannot be read is the core's to refuse and count.
      if (error instanceof GatewayError) return false;
      throw error;
    }
    if (message.channel !== CHANNEL || message.account !== account) return false;
    if (message.chat_kind !== "private" || message.kind !== "text" || isOwnEcho(message))
      return false;
    // A forwarded text is another person's words: it is never a command, and never an answer to a card.
    if (message.forwarded === true) return false;
    if (!allow.decide(message).answer) return false;
    const text = (message.text ?? "").trim();
    const command = commandOf(text);
    if (command === undefined && !CODE_ALONE.test(text.toUpperCase())) return false;
    if (!limit.take(CHANNEL)) {
      const detail = "the replies of this minute are used up, and what came after them waits";
      if (!isFull) note({ what: "limit_reached", code: "ERR_REPLY_LIMIT", detail });
      isFull = true;
      // The transport brings this message again, in its order: nothing is lost.
      throw new GatewayError("ERR_REPLY_LIMIT", detail);
    }
    isFull = false;
    const language = languageOf(text);
    let answer: string;
    try {
      await sweep();
      answer =
        command === undefined
          ? say("refused_short_only", language)
          : await answerFor(message, command, language);
    } catch (error) {
      note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      answer = say("answer_failed", language);
    }
    // The kernel takes the stored secrets out of the text before it is written down, as for any reply.
    const { text: clean } = await kernel.call("trust.redact", { text: answer });
    await enqueueReply(
      kernel,
      {
        channel: CHANNEL,
        chat_id: message.chat_id,
        reply_to: message.message_id,
        parts: partsOf(clean),
        idempotency_key: replyKey(`c${messageKey(message)}`),
      },
      clock,
    );
    return true;
  };

  const wrapped = new CommandTransport(
    transport,
    (raw) => spelledAs(raw, aliases),
    answerCommandOf,
  );
  await sweep();
  const running = await startChannel({
    transport: wrapped,
    gateway,
    worker,
    note,
    ...(options.pauseMs === undefined ? {} : { pauseMs: options.pauseMs }),
  });
  const timer = setInterval(() => {
    void sweep();
  }, 1_000);
  timer.unref();
  return {
    close: async () => {
      clearInterval(timer);
      await sweeping;
      await running.close();
    },
  };
}
