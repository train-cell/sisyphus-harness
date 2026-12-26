/**
 * The WhatsApp channel of the program (plan §13, H15, M6.4 brief). It is off until the owner switches it on. Its transport is given by the
 * caller: the program gives the played one in the mock mode, or the library's; nothing here makes one. It speaks only to a channel on this computer. Its messages go through the core: the core writes each message down, decides who may be
 * answered, keeps the limit of replies per minute and sends each reply through the durable outbox. The commands of H15 are the one part
 * that the core does not route: they need no project, so they are answered here, with the same durable steps.
 */
import { createHash } from "node:crypto";
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { answerMode, Voice, VoiceModes } from "@harness/voice";
import { Allowlist, checkRules } from "../core/allow.ts";
import { type RunningChannel, startChannel } from "../core/channel.ts";
import { isOwnEcho, REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import { type AnswerRequest, Gateway, type GatewayEvent } from "../core/gateway.ts";
import { messageKey } from "../core/inbound.ts";
import { Lease } from "../core/lease.ts";
import { ReplyLimit } from "../core/limits.ts";
import type { MockTransport } from "../core/mock-transport.ts";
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
  partKey,
} from "../core/types.ts";
import { OutboxWorker } from "../core/worker.ts";
import { passAlerts } from "./alerts.ts";
import { answerCommand } from "./answer.ts";
import { answerCard, CardBook, sendNewCards } from "./approvals.ts";
import { briefingLines } from "./briefing.ts";
import { type Command, cardNumber, commandOf } from "./commands.ts";
import { canAnswerHere, resolveWithDevice } from "./device.ts";
import { canonicalId } from "./identity.ts";
import { WHATSAPP_FLAG } from "./loader.ts";
import type { MemoryPort } from "./memory.ts";
import { MorningBook } from "./morning.ts";
import { computerZone } from "./owner-rules.ts";
import { ensurePluginFolder } from "./paths.ts";
import { ReminderBook, reminderAnswer } from "./reminders.ts";
import { answerChange, type ReviewPort, rollbackAnswer, sendNewChangeCards } from "./review.ts";
import { answerSubscribe, type SubscriptionLimits } from "./subscribe.ts";
import { mimetypeOf, SoundCache, type VoiceWiring } from "./voice.ts";
import { languageOf, say } from "./words.ts";

/** The name of this channel in the outbox, the lock and the rules. */
export const CHANNEL = "whatsapp";

/**
 * The key of the sound of a part that is sent as sound only: its own ID, so that the text of the part keeps its ID (a real account keeps one
 * message for one ID). The lookup of the text finds this sound when the text is absent, so no memory is needed after a restart.
 */
const soundKeyOf = (textKey: string): string => `${textKey}/sound`;
/** The key of the sound that comes beside a text part (`both`): another key, so that the lookup of the text never takes it for the text. */
const bothKeyOf = (textKey: string): string => `${textKey}/both`;
/** What WhatsApp takes in one message, as the channel counts it: characters, and at most this many. */
export const TRAITS: ChannelTraits = { counts: "characters", most: 4_000, settle_ms: 60_000 };

/**
 * The ports that the owner's program may connect (the ones that are optional in `WhatsAppOptions`). The gateway command reports which of them it
 * connected, and a test compares that list with this one: a new port that nobody connects is red. The type check below is red too, when a new
 * option is added without a line here.
 */
export const OPTIONAL_PORTS = [
  "aliases",
  "bindings",
  "memory",
  "projects",
  "review",
  "subscriptions",
  "timezone",
  "voice",
] as const;
export type OptionalPort = (typeof OPTIONAL_PORTS)[number];
/** The options that are not ports: they are always given, or they are for tests. */
type Required =
  | "kernel"
  | "appHome"
  | "env"
  | "clock"
  | "url"
  | "account"
  | "ownerChat"
  | "rules"
  | "answer"
  | "note"
  | "pauseMs"
  | "transport";
// Compile-time check: every optional option of WhatsAppOptions is either a port in OPTIONAL_PORTS or in Required.
type Unlisted = Exclude<keyof WhatsAppOptions, Required | OptionalPort>;
export const everyOptionListed: [Unlisted] extends [never] ? true : never = true;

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
  /** Voice notes (R2, R37): without it a voice note gets one sentence: voice is off. */
  readonly voice?: VoiceWiring;
  /** The changes that wait for the owner, as the program reads them (plan §13 function 3). Without it the changes are not shown here. */
  readonly review?: ReviewPort;
  /** The owner's time zone, by name, for reminders. Without it, the zone of this computer. */
  readonly timezone?: string;
  /** The alerts that the owner may subscribe to from the chat (R44). Without them `/subscribe` says that nothing is set up. */
  readonly subscriptions?: SubscriptionLimits;
  readonly note: (event: GatewayEvent) => void;
  /** The pause between two looks at what waits. A test makes it short. */
  readonly pauseMs?: number;
  /**
   * The channel's transport. The program gives the played one (mode `mock`) or the library's (mode `library`); a test gives its own, from its helper.
   * Nothing is made here: a channel without one is refused, so nothing reaches the library or the played channel by accident.
   */
  readonly transport: ChannelTransport;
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
  "subscribe",
  "unsubscribe",
]);

/** A bare short code, as on a card: the owner typed the code and nothing else. It is never an answer on its own. */
const CODE_ALONE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
/** How many voice notes of this process are remembered for `auto`: the oldest goes first. */
const HEARD_KEPT = 1000;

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
 * The transport of the channel with the commands in front. Each message gets its IDs in one spelling first, and then `route` decides: it
 * answers the message itself (undefined), or passes it on to the core (the message). A message that `route` cannot answer yet throws: the
 * transport then brings it again, in its own order.
 */
class CommandTransport implements ChannelTransport {
  readonly #inner: ChannelTransport;
  readonly #spell: (raw: unknown) => unknown;
  readonly #route: (spelled: unknown) => Promise<unknown>;
  readonly #sendPart: (message: OutboundMessage, index: number) => Promise<DeliveryResult>;

  constructor(
    inner: ChannelTransport,
    spell: (raw: unknown) => unknown,
    route: (spelled: unknown) => Promise<unknown>,
    sendPart: (message: OutboundMessage, index: number) => Promise<DeliveryResult>,
  ) {
    this.#inner = inner;
    this.#spell = spell;
    this.#route = route;
    this.#sendPart = sendPart;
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
    return this.#sendPart(message, index);
  }
  /**
   * A part that was sent as sound only has its sound under the audio key, and its text is not there: that is not a loss. So when the text
   * is not there, the sound is asked for. A part sent with its text and a sound has the other key, which this lookup never asks for.
   */
  async lookup(key: string): Promise<LookupResult> {
    const text = await this.#inner.lookup(key);
    if (text !== "absent") return text;
    return this.#inner.lookup(soundKeyOf(key));
  }
  onMessage(handler: (message: InboundMessage) => unknown): void {
    this.#inner.onMessage(async (raw) => {
      const next = await this.#route(this.#spell(raw));
      if (next === undefined) return undefined;
      return handler(next as InboundMessage);
    });
  }
}

const codeOf = (error: unknown): string =>
  error instanceof KernelError || error instanceof GatewayError ? error.code : "ERR_UNKNOWN";
const detailOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A transport that can send a sound: the played one can, and the library's cannot (its sound is sent as text). */
function canSound(
  value: ChannelTransport,
): value is ChannelTransport & Pick<MockTransport, "sendSound"> {
  return typeof (value as { sendSound?: unknown }).sendSound === "function";
}

/**
 * Starts the channel. Throws when it is off, when the mode is neither of the two, when the caller gives no transport, or when a played
 * transport is not on this computer.
 */
export async function startWhatsapp(options: WhatsAppOptions): Promise<WhatsAppChannel> {
  const { kernel, appHome, clock, note } = options;
  // An unknown mode is refused here. Which transport runs is the caller's choice, so the mode is not kept.
  gatewayModeOf(options.env);
  if (!(await isOn(kernel, WHATSAPP_FLAG)))
    throw new GatewayError("ERR_WHATSAPP_OFF", "the WhatsApp channel is off");
  ensurePluginFolder(appHome);
  // The audio that an earlier process left in the temporary folder goes now, before any message is taken.
  const sounds = SoundCache.open(appHome);
  const wiring = options.voice;
  const hearer =
    wiring === undefined ? undefined : new Voice({ program: wiring.program, flags: wiring.flags });
  const modes = new VoiceModes();
  const reminders = ReminderBook.open(appHome);
  const zoneName = options.timezone ?? computerZone();
  // The voice notes heard in this process. An answer to one of them is a spoken answer when the chat chooses `auto`.
  const heardIds = new Set<string>();
  // The replies that the channel writes itself (echoes, voice words, command answers): they stay text, whatever the choice.
  const plainKeys = new Set<string>();
  const remember = (set: Set<string>, value: string): void => {
    set.add(value);
    if (set.size > HEARD_KEPT) set.delete(set.values().next().value as string);
  };
  const aliases = options.aliases ?? new Map<string, string>();
  const account = canonicalId(options.account, aliases) ?? options.account;
  const ownerChat = canonicalId(options.ownerChat, aliases) ?? options.ownerChat;
  const rules = checkRules(CHANNEL, canonicalRules(options.rules, aliases));
  const allow = new Allowlist({ [CHANNEL]: rules });
  const limit = new ReplyLimit(rules.max_replies_per_minute, clock);
  const book = CardBook.open(appHome);
  const transport: ChannelTransport | undefined = options.transport;
  if (transport === undefined)
    throw new GatewayError(
      "ERR_TRANSPORT_NOT_GIVEN",
      "the channel needs its transport: the program gives the played one or the library's, and a test gives its own",
    );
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
  // A damaged reminders file was kept beside: the owner is told once, under a key made from the name of that file.
  if (reminders.damaged !== undefined)
    await enqueueReply(
      kernel,
      {
        channel: CHANNEL,
        chat_id: ownerChat,
        parts: [`${REPLY_PREFIX}${say("reminders_damaged", "both", { name: reminders.damaged })}`],
        idempotency_key: replyKey(reminders.damaged),
      },
      clock,
    );
  // Both the outbox and the inbound messages go through this transport: its parts may come with a sound (see `sendPart`).
  const wrapped = new CommandTransport(
    transport,
    (raw) => spelledAs(raw, aliases),
    (spelled) => routeMessage(spelled),
    (message, index) => sendPart(message, index),
  );
  const worker = new OutboxWorker({
    kernel,
    transport: wrapped,
    channel: CHANNEL,
    lease: lease(),
    clock,
  });
  let isFull = false;

  // The cards of the open questions. One sweep runs at a time, so that a card is made once even when two sweeps meet.
  let sweeping: Promise<void> = Promise.resolve();
  const sweep = (): Promise<void> => {
    sweeping = sweeping.then(async () => {
      try {
        await sendNewCards(kernel, book, ownerChat, CHANNEL, clock, canAnswerHere(appHome));
        if (options.review !== undefined)
          await sendNewChangeCards(kernel, options.review, book, ownerChat, CHANNEL, clock);
      } catch (error) {
        note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      }
    });
    return sweeping;
  };

  // The alerts that cron wrote go to the subscribed destination. One pass runs at a time, as the sweep of the cards does.
  let alerting: Promise<void> = Promise.resolve();
  const alertsPass = (): Promise<void> => {
    alerting = alerting.then(async () => {
      try {
        await passAlerts({
          kernel,
          appHome,
          channel: CHANNEL,
          clock,
          note,
          zone: zoneName,
          ...(options.review === undefined ? {} : { review: options.review }),
          // The lines of the kept briefing, read from the kernel and the store when its job is due (R5).
          briefing: () =>
            briefingLines({
              kernel,
              clock,
              zone: zoneName,
              savedReminders: reminders.saved.map((item) => item.job_id),
              language: MorningBook.open(appHome).state.language ?? "en",
              ...(options.memory === undefined ? {} : { memory: options.memory }),
              projects: options.projects ?? (async () => []),
            }),
        });
      } catch (error) {
        note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      }
    });
    return alerting;
  };

  /** `/voice auto|text|audio`: the answer for the choice, and a note when the voice is off, since then no sound is sent. */
  const voiceModeAnswer = (
    chat: string,
    text: string,
    language: ReturnType<typeof languageOf>,
  ): string => {
    const reply = modes.command(chat, text);
    if (reply === null)
      throw new GatewayError("ERR_VOICE_COMMAND", "the text is not a /voice command");
    const words =
      language === "el" ? reply.el : language === "en" ? reply.en : `${reply.el}\n${reply.en}`;
    const speaking = wiring?.flags.isOn("speak") === true;
    return modes.of(chat) === "text" || speaking
      ? words
      : `${words}\n${say("voice_sound_not_sent", language)}`;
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
    if (command.kind === "diff" || command.kind === "approve" || command.kind === "reject") {
      // A number that names a change is answered from the change; any other card is a question of the kernel.
      const number = cardNumber(command.id);
      const entry = number === undefined ? undefined : book.byNumber(Number(number));
      if (entry?.change !== undefined)
        return answerChange(options.review, message, command, entry, language);
      return answerCard(kernel, book, message, command, language, clock, (params) =>
        resolveWithDevice(appHome, params),
      );
    }
    if (command.kind === "rollback") return rollbackAnswer(command.artifact, language);
    if (command.kind === "subscribe" || command.kind === "unsubscribe")
      return answerSubscribe(
        { appHome, clock, limits: options.subscriptions, aliases },
        command,
        language,
      );
    if (command.kind === "voice")
      return voiceModeAnswer(message.chat_id, message.text ?? "", language);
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

  /** One reply of the minute. Past the limit the message is brought again later, in its order: nothing is lost. */
  const takeSlot = (): void => {
    if (limit.take(CHANNEL)) {
      isFull = false;
      return;
    }
    const detail = "the replies of this minute are used up, and what came after them waits";
    if (!isFull) note({ what: "limit_reached", code: "ERR_REPLY_LIMIT", detail });
    isFull = true;
    throw new GatewayError("ERR_REPLY_LIMIT", detail);
  };

  /**
   * Puts a reply to the message into the durable outbox. The one answer of a message has the message in its key and nothing else, so a message
   * that comes again after a stop gets no second answer in other words: the first one counts, as in the core. What was heard (`heard`) has
   * its words in the key too: when a voice note is heard again in other words, the owner has to see the words that are used now.
   */
  const replyTo = async (
    message: InboundMessage,
    text: string,
    what: "answer" | "heard" = "answer",
  ): Promise<void> => {
    // The kernel takes the stored secrets out of the text before it is written down, as for any reply.
    const { text: clean } = await kernel.call("trust.redact", { text });
    const words = createHash("sha256").update(clean).digest("hex").slice(0, 12);
    const key = replyKey(
      what === "heard" ? `h${words}${messageKey(message)}` : `a${messageKey(message)}`,
    );
    remember(plainKeys, key);
    try {
      await enqueueReply(
        kernel,
        {
          channel: CHANNEL,
          chat_id: message.chat_id,
          reply_to: message.message_id,
          parts: partsOf(clean),
          idempotency_key: key,
        },
        clock,
      );
    } catch (error) {
      // intentionally ignored: an answer to this message is in the outbox already, from before a stop. That one is sent.
      if (!(error instanceof KernelError) || error.code !== "ERR_COMMAND_CONFLICT") throw error;
    }
  };

  /**
   * A voice note of the owner. It is heard here, and its words go on to the core as a request, typed by the person: they are never read
   * as a command. Undefined when the answer is already sent (voice off, too long, failed); else the message with the heard words.
   */
  const answerVoice = async (message: InboundMessage): Promise<InboundMessage | undefined> => {
    takeSlot();
    remember(heardIds, message.message_id);
    if (wiring === undefined || hearer === undefined || !wiring.flags.isOn("hear")) {
      await replyTo(message, say("voice_off", "both"));
      return undefined;
    }
    let heard: Awaited<ReturnType<Voice["hear"]>>;
    try {
      const sound = await wiring.fetchSound(message.media_ref ?? "");
      heard = await sounds.turn(sound, (bytes) => hearer.hear(bytes, true));
    } catch (error) {
      note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      await replyTo(message, say("voice_failed", "both"));
      return undefined;
    }
    if (heard.kind === "write") {
      const word =
        heard.code === "ERR_VOICE_OFF"
          ? "voice_off"
          : heard.code === "ERR_VOICE_LONG"
            ? "voice_long"
            : "voice_failed";
      await replyTo(message, say(word, "both"));
      return undefined;
    }
    await replyTo(message, heard.echo, "heard");
    return { ...message, kind: "text", text: heard.text };
  };

  /** The owner's reminder request, or undefined when the text is none of them. A failure is noted and answered, never sent to the core. */
  const reminderOwnerAnswer = async (
    message: InboundMessage,
    text: string,
  ): Promise<string | undefined> => {
    try {
      return await reminderAnswer(
        {
          kernel,
          appHome,
          clock,
          book: reminders,
          zone: zoneName,
          chatId: message.chat_id,
          channel: CHANNEL,
          messageKey: message.message_id,
        },
        text,
        languageOf(text),
      );
    } catch (error) {
      note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      return say("answer_failed", languageOf(text));
    }
  };

  /** Answers one typed command of the owner. False when the message is not one for this function, and the core takes it. */
  const answerCommandOf = async (message: InboundMessage): Promise<boolean> => {
    const text = (message.text ?? "").trim();
    if (
      message.chat_kind === "private" &&
      message.chat_id === ownerChat &&
      message.sender_id === ownerChat
    ) {
      // A reminder, a list, a stop or a yes of the owner, in the owner's own chat: the reminders answer them (R5).
      const reminded = await reminderOwnerAnswer(message, text);
      if (reminded !== undefined) {
        takeSlot();
        await replyTo(message, reminded);
        return true;
      }
    }
    const command = commandOf(text);
    if (command === undefined && !CODE_ALONE.test(text.toUpperCase())) return false;
    takeSlot();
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
    await replyTo(message, answer);
    return true;
  };

  /**
   * The route of each message: a message that is not for this channel, or that the owner did not allow, goes to the core. A voice note and a
   * typed command are answered here. Everything else goes to the core, which answers it.
   */
  const routeMessage = async (spelled: unknown): Promise<unknown> => {
    let message: InboundMessage;
    try {
      message = parseInbound(spelled);
    } catch (error) {
      // A message that cannot be read is the core's to refuse and count.
      if (error instanceof GatewayError) return spelled;
      throw error;
    }
    if (message.channel !== CHANNEL || message.account !== account) return spelled;
    if (message.chat_kind !== "private" || isOwnEcho(message)) return spelled;
    // A forwarded text is another person's words: it is never a command, and never an answer to a card.
    if (message.forwarded === true) return spelled;
    const decision = allow.decide(message);
    if (!decision.answer) {
      // Counted, and nothing more: no name and no word of the sender are noted.
      note({ what: "message_refused", code: decision.reason, detail: message.kind });
      return spelled;
    }
    // The owner's words set the language of the digest, so that the morning message is said in the chat's language.
    const ownerText = (message.text ?? "").trim();
    if (
      message.kind === "text" &&
      message.chat_id === ownerChat &&
      message.sender_id === ownerChat &&
      ownerText !== ""
    ) {
      const language = languageOf(ownerText);
      if (language !== "both") MorningBook.open(appHome).noteLanguage(language);
    }
    if (message.kind === "voice") return answerVoice(message);
    return (await answerCommandOf(message)) ? undefined : spelled;
  };

  /** The summary that is spoken for a text: its first line that has words in it. */
  const summaryOf = (words: string): string => {
    const first = words.split("\n").find((line) => line.trim() !== "");
    return first === undefined ? words : first.trim();
  };

  /**
   * One text part of an answer. Its sound goes out first when the chat's choice and the voice say so, and its text follows unless the choice
   * is sound only. A sound that is not sent, or a voice that is off or fails, leaves the text to come: the text is never lost for the sound.
   */
  const sendPart = async (message: OutboundMessage, index: number): Promise<DeliveryResult> => {
    const mode = modes.of(message.chat_id);
    const cameAsVoice = message.reply_to !== undefined && heardIds.has(message.reply_to);
    const choice = answerMode(mode, cameAsVoice);
    // A transport that cannot send a sound (the library's) sends the text: the words are never lost for the sound.
    if (
      hearer === undefined ||
      choice === "text" ||
      plainKeys.has(message.idempotency_key) ||
      !canSound(transport)
    )
      return transport.send(message, index);
    // The marker of a text reply is not spoken: the words are the answer. With `both` only the summary, the first line, is spoken; the
    // text that follows it has all of the answer, so what cannot be heard (a diff, the counts, the command) is still read.
    const words = (message.parts[index] ?? "").replace(new RegExp(`^${REPLY_PREFIX}`, "u"), "");
    const reply = await hearer.reply(
      choice === "both" ? summaryOf(words) : words,
      mode,
      cameAsVoice,
    );
    if (reply.note !== undefined)
      note({ what: "answer_failed", code: "ERR_VOICE_OUT", detail: reply.note });
    if (reply.sound === undefined) return transport.send(message, index);
    const soundKey =
      choice === "audio" ? soundKeyOf(partKey(message, index)) : bothKeyOf(partKey(message, index));
    const sent = await sounds.turn(reply.sound.data, (bytes) =>
      transport.sendSound(
        message.channel,
        message.chat_id,
        soundKey,
        bytes,
        mimetypeOf(reply.sound?.form ?? "ogg"),
      ),
    );
    // A sound that is not confirmed may be there. The part is then uncertain, and the channel is asked before any new try; nothing goes
    // out as text in its place, so the owner does not get the same answer twice.
    if (sent === "uncertain") {
      note({ what: "answer_failed", code: "ERR_VOICE_OUT", detail: "the sound was not confirmed" });
      return "uncertain";
    }
    if (sent !== "delivered") {
      note({ what: "answer_failed", code: "ERR_VOICE_OUT", detail: "the sound was not sent" });
      return transport.send(message, index);
    }
    if (choice === "audio") return "delivered";
    return transport.send(message, index);
  };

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
    void alertsPass();
  }, 1_000);
  timer.unref();
  return {
    close: async () => {
      clearInterval(timer);
      await sweeping;
      await alerting;
      await running.close();
      await options.voice?.program.close();
    },
  };
}
