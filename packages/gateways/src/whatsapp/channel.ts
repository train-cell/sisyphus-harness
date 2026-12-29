/**
 * The WhatsApp channel of the program (plan §13, H15, M6.4 brief). It is off until the owner switches it on. Its transport is given by the
 * caller: the program gives the played one in the mock mode, or the library's; nothing here makes one. It speaks only to a channel on this computer. Its messages go through the core: the core writes each message down, decides who may be
 * answered, keeps the limit of replies per minute and sends each reply through the durable outbox. The commands of H15 are the one part
 * that the core does not route: they need no project, so they are answered here, with the same durable steps.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { answerMode, Voice, VoiceFlags } from "@harness/voice";
import { Allowlist, checkRules } from "../core/allow.ts";
import { type RunningChannel, startChannel } from "../core/channel.ts";
import { isOwnEcho, REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import { type AnswerRequest, Gateway, type GatewayEvent } from "../core/gateway.ts";
import { messageKey, waitingMessages } from "../core/inbound.ts";
import { Lease } from "../core/lease.ts";
import { ReplyLimit } from "../core/limits.ts";
import type { MockTransport } from "../core/mock-transport.ts";
import { gatewayModeOf } from "../core/mode.ts";
import { replyKey } from "../core/outbox.ts";
import { replyOnce } from "../core/reply.ts";
import { type Binding, type ProjectEntry, routeOf } from "../core/router.ts";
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
import { answerCommand, type CallsPort, type ModelsPort, unknownText } from "./answer.ts";
import { awayText } from "./away-answer.ts";
import { briefingLines } from "./briefing.ts";
import { type Command, commandOf, memoryCommandOf } from "./commands.ts";
import { Decisions } from "./decisions.ts";
import { canonicalId } from "./identity.ts";
import { isForLater, Lane } from "./lane.ts";
import { WHATSAPP_FLAG } from "./loader.ts";
import type { MemoryPort } from "./memory.ts";
import { localDayOf, MorningBook } from "./morning.ts";
import { type BoundReply, TRAITS, wordsKey } from "./outgoing.ts";
import { computerZone } from "./owner-rules.ts";
import { ensurePluginFolder } from "./paths.ts";
import {
  askOf,
  isForReminders,
  ReminderBook,
  type ReminderOptions,
  reminderAnswer,
  waitsForYes,
} from "./reminders.ts";
import type { ReviewPort } from "./review.ts";
import { type ScreenPort, screenText } from "./screen.ts";
import { answerSubscribe, isDestination, type SubscriptionLimits } from "./subscribe.ts";
import { mimetypeOf, SoundCache, type VoiceWiring } from "./voice.ts";
import { VoiceBook } from "./voice-book.ts";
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

/**
 * The ports that the owner's program may connect (the ones that are optional in `WhatsAppOptions`). The gateway command reports which of them it
 * connected, and a test compares that list with this one: a new port that nobody connects is red. The type check below is red too, when a new
 * option is added without a line here.
 */
export const OPTIONAL_PORTS = [
  "aliases",
  "bindings",
  "calls",
  "memory",
  "models",
  "projects",
  "review",
  "screen",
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
  /** The last call of each model in the last 24 hours, for the speeds of `/models`. Null while they are read. Without it no speed is told. */
  readonly calls?: CallsPort["calls"];
  /** The models that the owner has set up, for `/models` and `/status`. Without it only the profiles of the kernel are told. */
  readonly models?: ModelsPort;
  /** The memory program, when one runs. Without it the memory commands say that they are not connected. */
  readonly memory?: MemoryPort;
  /** Voice notes (R2, R37): without it a voice note gets one sentence: voice is off. */
  readonly voice?: VoiceWiring;
  /** The changes that wait for the owner, as the program reads them (plan §13 function 3). Without it the changes are not shown here. */
  readonly review?: ReviewPort;
  /** The picture of this program's own page for `/screenshot`. Without it, or without the owner's word at the computer, no picture is taken. */
  readonly screen?: ScreenPort;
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

export type WhatsAppChannel = RunningChannel;

/**
 * Only the answer of the core to a request is spoken. Everything that the channel writes itself stays text, whatever the chat has chosen: a
 * card with its code, an alert, the answer to a command, or what was heard has to be read. The key says which of them a reply is, also after
 * a restart: the core names its answer by the message alone (`messageKey`), and the owner's `again` puts the attempt behind it.
 */
const isRunAnswer = (key: string): boolean => /^hx-[0-9a-f]{40}(-a\d+)?$/.test(key);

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
 * The transport of the channel with the commands in front. Each message gets its IDs in one spelling first, and then `take` decides: it
 * writes the message down for the channel's own lane (true), or leaves it to the core. A message that cannot be written down throws: the
 * transport then brings it again, in its own order.
 */
class CommandTransport implements ChannelTransport {
  readonly #inner: ChannelTransport;
  readonly #spell: (raw: unknown) => unknown;
  readonly #take: (spelled: unknown) => Promise<boolean>;
  #core: (message: InboundMessage) => unknown = () => undefined;
  readonly #sendPart: (message: OutboundMessage, index: number) => Promise<DeliveryResult>;
  readonly #decisions: Pick<Decisions, "leaves" | "arrived">;

  constructor(
    inner: ChannelTransport,
    spell: (raw: unknown) => unknown,
    take: (spelled: unknown) => Promise<boolean>,
    sendPart: (message: OutboundMessage, index: number) => Promise<DeliveryResult>,
    decisions: Pick<Decisions, "leaves" | "arrived">,
  ) {
    this.#inner = inner;
    this.#spell = spell;
    this.#take = take;
    this.#sendPart = sendPart;
    this.#decisions = decisions;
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
  /** What the channel says about a part is written down before the outbox hears it: after a stop between the two the part is asked for again. */
  async send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
    const part = partKey(message, index);
    this.#decisions.leaves(part, message.chat_id);
    const result = await this.#sendPart(message, index);
    if (result === "delivered") this.#decisions.arrived(part);
    return result;
  }
  /**
   * A part that was sent as sound only has its sound under the audio key, and its text is not there: that is not a loss. So when the text
   * is not there, the sound is asked for. A part sent with its text and a sound has the other key, which this lookup never asks for.
   */
  async lookup(key: string): Promise<LookupResult> {
    const text = await this.#inner.lookup(key);
    if (text === "present") this.#decisions.arrived(key);
    if (text !== "absent") return text;
    return this.#inner.lookup(soundKeyOf(key));
  }
  onMessage(handler: (message: InboundMessage) => unknown): void {
    this.#core = handler;
    this.#inner.onMessage(async (raw) => {
      const spelled = this.#spell(raw);
      if (await this.#take(spelled)) return undefined;
      return handler(spelled as InboundMessage);
    });
  }
  /** Gives a message of the channel's own lane to the core, as if it had just come. */
  async passOn(message: InboundMessage): Promise<void> {
    await this.#core(message);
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
  const voices = VoiceBook.open(appHome);
  const reminders = ReminderBook.open(appHome);
  const zoneName = options.timezone ?? computerZone();
  const local = { clock, zone: zoneName };
  const aliases = options.aliases ?? new Map<string, string>();
  const account = canonicalId(options.account, aliases) ?? options.account;
  const ownerChat = canonicalId(options.ownerChat, aliases) ?? options.ownerChat;
  const rules = checkRules(CHANNEL, canonicalRules(options.rules, aliases));
  const allow = new Allowlist({ [CHANNEL]: rules });
  const limit = new ReplyLimit(rules.max_replies_per_minute, clock);
  const decisions = new Decisions({
    ...{ kernel, appHome, channel: CHANNEL, ownerChat, traits: TRAITS, clock, note },
    ...{ zone: zoneName, review: options.review },
  });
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
    limit,
    lease: lease(),
    projects: options.projects ?? (async () => []),
    bindings: options.bindings ?? [],
    session: { surface: "whatsapp", mode: "ask", model_profile: "default" },
    clock,
    answer: options.answer,
    note,
  });
  /** A word of the program to the owner. The same name is the same word: it is sent once. */
  const tellOwner = (text: string, name: string): Promise<boolean> =>
    replyOnce(
      kernel,
      { channel: CHANNEL, chat_id: ownerChat, text, key: replyKey(name) },
      TRAITS,
      clock,
    );
  // Both the outbox and the inbound messages go through this transport: its parts may come with a sound (see `sendPart`).
  const wrapped = new CommandTransport(
    transport,
    (raw) => spelledAs(raw, aliases),
    (spelled) => takeMessage(spelled),
    (message, index) => sendPart(message, index),
    decisions,
  );
  const worker = new OutboxWorker({
    kernel,
    transport: wrapped,
    channel: CHANNEL,
    lease: lease(),
    clock,
  });
  let isFull = false;
  let isClosing = false;

  const right = lease();
  /**
   * A piece of work that runs each second: one at a time, and only while this program has the right to work for the channel. What goes wrong
   * is told once, until it works again.
   */
  const passOf = (work: () => Promise<void>) => {
    let last: Promise<void> = Promise.resolve();
    let fault = "";
    const once = async (): Promise<void> => {
      try {
        if ((await right.take()) === null) return;
        await work();
        fault = "";
      } catch (error) {
        const code = codeOf(error);
        if (code !== fault) note({ what: "answer_failed", code, detail: detailOf(error) });
        fault = code;
      }
    };
    return {
      run: (): Promise<void> => {
        last = last.then(once);
        return last;
      },
      ended: (): Promise<void> => last,
    };
  };

  // The cards of the open questions, and of the changes that wait for the owner.
  let told: string | undefined;
  const cards = passOf(async () => {
    // A damaged file of the reminders was put beside: the owner hears it once.
    const name = reminders.damaged;
    if (name !== undefined && name !== told)
      await tellOwner(say("reminders_damaged", "both", { name }), name);
    told = name;
    await decisions.sendCards();
  });

  // The alerts that cron wrote go to the subscribed destination.
  const alerts = passOf(async () => {
    try {
      await passAlerts({
        kernel,
        appHome,
        channel: CHANNEL,
        clock,
        note,
        ownerChat,
        allows: (destination) => isDestination(options.subscriptions, destination, aliases),
        reminderJobs: () => reminders.saved.map((item) => item.job_id),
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
      // Without the record nobody knows where the alerts go: they wait, and the owner hears it once a day.
      if (codeOf(error) === "ERR_SUBSCRIPTION") {
        const day = localDayOf(clock.now().getTime(), zoneName);
        await tellOwner(say("alerts_damaged", "both"), `alerts-damaged-${day}`);
      }
      throw error;
    }
  });

  /** The switches of the voice as they stand now. Without a voice they are all off. */
  const voiceFlags = async (): Promise<VoiceFlags> =>
    wiring === undefined ? VoiceFlags.allOff() : await wiring.flags();

  /** `/voice auto|text|audio`: the answer for the choice, and a note when the voice is off, since then no sound is sent. */
  const voiceModeAnswer = async (
    chat: string,
    text: string,
    language: ReturnType<typeof languageOf>,
  ): Promise<string> => {
    const reply = voices.command(chat, text);
    if (reply === null)
      throw new GatewayError("ERR_VOICE_COMMAND", "the text is not a /voice command");
    const words =
      language === "el" ? reply.el : language === "en" ? reply.en : `${reply.el}\n${reply.en}`;
    return voices.of(chat) === "text" || (await voiceFlags()).isOn("speak")
      ? words
      : `${words}\n${say("voice_sound_not_sent", language)}`;
  };

  /** The owner's commands: a card is answered only from the owner's own account; a setting only from the owner's own chat. */
  const answerFor = async (
    message: InboundMessage,
    keptMs: number,
    command: Command,
    language: ReturnType<typeof languageOf>,
  ): Promise<string | BoundReply> => {
    const isOwnersChat = message.chat_id === ownerChat && message.sender_id === ownerChat;
    const isCard =
      command.kind === "diff" || command.kind === "approve" || command.kind === "reject";
    if (OWNER_ONLY.has(command.kind) && (isCard ? message.sender_id !== ownerChat : !isOwnersChat))
      return Promise.resolve(say("refused_owner_only", language));
    if (command.kind === "diff" || command.kind === "approve" || command.kind === "reject")
      return decisions.answer(message, keptMs, command, language);
    if (command.kind === "rollback") return decisions.rollback(message, command.change, language);
    if (command.kind === "subscribe" || command.kind === "unsubscribe")
      return answerSubscribe(
        { appHome, ...local, limits: options.subscriptions, aliases },
        command,
        language,
      );
    if (command.kind === "voice")
      return voiceModeAnswer(message.chat_id, `/voice ${command.mode}`, language);
    if (command.kind === "unknown_slash") return unknownText(message.text ?? "", language);
    if (command.kind === "away")
      return awayText(kernel, language, command.on, {
        key: messageKey(message),
        said_ms: Date.parse(message.received_at),
        now_ms: clock.now().getTime(),
        zone: zoneName,
      });
    if (command.kind === "screenshot")
      return screenText(
        {
          ...{ screen: options.screen, transport, channel: CHANNEL, ownerChat, note },
          key: replyKey(`p${messageKey(message)}`),
        },
        language,
      );
    if (command.kind !== "recall" && command.kind !== "remember")
      return answerCommand(
        kernel,
        language,
        command,
        undefined,
        options.calls === undefined
          ? undefined
          : { calls: options.calls, nowMs: clock.now().getTime() },
        options.models,
      );
    // The memory of a chat is the memory of the project that the chat is bound to, of the only project there is, or of the one named in front.
    const route = routeOf(
      { ...message, text: memoryCommandOf(message.text ?? "")?.tag ?? "" },
      await (options.projects ?? (async () => []))(),
      options.bindings ?? [],
    );
    const memory =
      options.memory === undefined
        ? undefined
        : {
            port: options.memory,
            ...(route.kind === "route"
              ? { project: route.project_id, names: [] }
              : { project: undefined, names: route.names }),
          };
    return answerCommand(kernel, language, command, memory);
  };

  /** The messages that have their place in the limit and are not done: one that is tried again takes no second place. */
  const placed = new Set<string>();

  /** One reply of the minute. Past the limit the message waits in its lane, and what came after it too: nothing is lost. */
  const takeSlot = (message: InboundMessage): void => {
    const key = messageKey(message);
    if (placed.has(key)) return;
    if (limit.take(CHANNEL)) {
      placed.add(key);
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
   * that comes again after a stop gets no second answer in other words: the first one counts, as in the core. What was heard has its words in
   * the key too: when a voice note is heard again in other words, the owner has to see the words that are used now. So has what a later yes
   * stands on (`BoundReply`).
   */
  const replyTo = async (message: InboundMessage, answer: string | BoundReply): Promise<void> => {
    const { text, key } =
      typeof answer === "string"
        ? { text: answer, key: replyKey(`a${messageKey(message)}`) }
        : answer;
    const { chat_id, message_id: reply_to } = message;
    await replyOnce(kernel, { channel: CHANNEL, chat_id, reply_to, text, key }, TRAITS, clock);
  };

  /**
   * A voice note of the owner. It is heard here, and its words go on as a request, typed by the person: they are never read as a command
   * and never as an answer to a card. Undefined when the answer is already sent (voice off, too long, failed); else the message with the heard words.
   */
  const answerVoice = async (message: InboundMessage): Promise<InboundMessage | undefined> => {
    takeSlot(message);
    voices.noteHeard(message.message_id);
    const flags = await voiceFlags();
    if (wiring === undefined || !flags.isOn("hear")) {
      await replyTo(message, say("voice_off", "both"));
      return undefined;
    }
    let heard: Awaited<ReturnType<Voice["hear"]>>;
    try {
      const sound = await wiring.fetchSound(message.media_ref ?? "");
      const hearer = new Voice({ program: wiring.program, flags });
      heard = await sounds.turn(sound, (bytes) => hearer.hear(bytes, true));
    } catch (error) {
      if (isClosing || isForLater(error)) throw error;
      note({ what: "answer_failed", code: codeOf(error), detail: detailOf(error) });
      await replyTo(message, say("voice_failed", "both"));
      return undefined;
    }
    if (heard.kind === "write") {
      // The speech program ends with the channel. The note was not at fault, so it waits for the next start.
      if (isClosing) throw new GatewayError("ERR_CHANNEL_CLOSED", "the channel is closing");
      const word =
        heard.code === "ERR_VOICE_OFF"
          ? "voice_off"
          : heard.code === "ERR_VOICE_LONG"
            ? "voice_long"
            : "voice_failed";
      // The words have a line in each language; the terminal of the gateway is English.
      const detail = heard.reason.split("\n").at(-1) ?? "";
      if (word === "voice_failed") note({ what: "answer_failed", code: heard.code, detail });
      await replyTo(message, say(word, "both"));
      return undefined;
    }
    const { echo } = heard;
    await replyTo(message, { text: echo, key: wordsKey("h", message, echo) });
    return { ...message, kind: "text", text: heard.text };
  };

  /**
   * Answers words of the owner that look like an answer to a card and are none, typed or heard: the card comes once more, nothing is decided and no
   * task begins with them. False when they are something else.
   */
  const answerHint = async (message: InboundMessage): Promise<boolean> => {
    if (message.chat_id !== ownerChat || message.sender_id !== ownerChat) return false;
    const text = (message.text ?? "").trim();
    const hint = await decisions.hint(ownerChat, text, languageOf(text));
    if (hint === undefined) return false;
    takeSlot(message);
    await replyTo(message, hint);
    return true;
  };

  /**
   * Answers a spoken yes or no of the owner while a change that goes back or a reminder waits for a typed one: a voice decides nothing (H15), and
   * the owner hears to type it. No task begins with it. False when nothing waits for such a word.
   */
  const answerSpokenWord = async (message: InboundMessage): Promise<boolean> => {
    if (message.chat_id !== ownerChat || message.sender_id !== ownerChat) return false;
    const text = (message.text ?? "").trim();
    const hasReminder = waitsForYes(reminders, ownerChat, clock);
    const answer = await decisions.spokenWord(message, text, hasReminder, languageOf(text));
    if (answer === undefined) return false;
    takeSlot(message);
    await replyTo(message, answer);
    return true;
  };

  /**
   * Answers one typed command of the owner. False when the message is not one for this function, and the core takes it. A failure goes to the
   * lane, which tries the message again and says so at the end: each command may be carried out twice without harm.
   */
  const answerCommandOf = async (message: InboundMessage, keptMs: number): Promise<boolean> => {
    // The words of an edit are not read: what came first counts, and the core says so.
    if (message.kind !== "text") return false;
    const text = (message.text ?? "").trim();
    const language = languageOf(text);
    if (message.chat_id === ownerChat && message.sender_id === ownerChat) {
      // A yes to a change that goes back is one to nothing else, so it is looked at before the reminders.
      if (decisions.isWord(message, text)) {
        takeSlot(message);
        const decided = await decisions.answerWord(message, keptMs, text, language);
        if (decided !== undefined) {
          await replyTo(message, decided);
          return true;
        }
      }
      // A reminder, a list, a stop or a yes of the owner, in the owner's own chat: the reminders answer them (R5).
      const asked: ReminderOptions = {
        kernel,
        appHome,
        clock,
        book: reminders,
        zone: zoneName,
        chatId: message.chat_id,
        channel: CHANNEL,
        messageKey: message.message_id,
      };
      if (isForReminders(asked, text)) {
        // The place first: a command that is carried out and then has no place for its answer would be carried out again.
        takeSlot(message);
        // What the owner asks for now has a question of its own, and the next yes is one to that.
        if (askOf(text)?.kind !== "yes") decisions.forget(message.chat_id);
        await replyTo(message, await reminderAnswer(asked, text, language));
        return true;
      }
    }
    const command = memoryCommandOf(text)?.command ?? commandOf(text);
    if (command === undefined && !CODE_ALONE.test(text.toUpperCase())) return answerHint(message);
    takeSlot(message);
    await cards.run();
    const answer =
      command === undefined
        ? say("refused_short_only", language)
        : await answerFor(message, keptMs, command, language);
    await replyTo(message, answer);
    return true;
  };

  /**
   * Tells a new task that another message of its chat is still being worked on, and which question of the owner holds that one up. Only the first
   * one that waits is told: the person knows it then for all that come after it. An answer never waits for this word: when the minute has many replies already, it is left out.
   */
  const tellOfTurn = async (message: InboundMessage): Promise<void> => {
    const { chat_id, message_id: reply_to } = message;
    const inWork = (await waitingMessages(kernel, CHANNEL, () => undefined)).filter(
      (one) => one.message.chat_id === chat_id && one.message.message_id !== reply_to,
    );
    if (inWork.length !== 1 || !limit.takeSpare(CHANNEL)) return;
    const language = languageOf(message.text ?? "");
    const cards = chat_id === ownerChat ? await decisions.waiting(chat_id, language) : "";
    const text = [
      say("task_waits", language),
      ...(cards === "" ? [] : [say("task_waits_for_you", language), cards]),
    ].join("\n");
    const key = replyKey(`w${messageKey(message)}`);
    await replyOnce(kernel, { channel: CHANNEL, chat_id, reply_to, text, key }, TRAITS, clock);
  };

  /**
   * Whether the channel looks at a message before the core: then it is written down here. A message that cannot be read, is not for this
   * channel, comes from a group or from somebody whom the owner did not allow, is the core's to refuse and count. A forwarded text is another
   * person's words: it is never a command and never an answer to a card, so it is the core's too.
   */
  const takeMessage = async (spelled: unknown): Promise<boolean> => {
    let message: InboundMessage;
    try {
      message = parseInbound(spelled);
    } catch (error) {
      if (error instanceof GatewayError) return false;
      throw error;
    }
    if (message.channel !== CHANNEL || message.account !== account) return false;
    if (message.chat_kind !== "private" || isOwnEcho(message) || message.forwarded === true)
      return false;
    const decision = allow.decide(message);
    if (!decision.answer) {
      // Counted, and nothing more: no name and no word of the sender are noted.
      note({ what: "message_refused", code: decision.reason, detail: message.kind });
      return false;
    }
    await lane.keep(message);
    return true;
  };

  /** One message of the lane: a voice note and a typed command are answered here, and everything else goes to the core, which answers it. */
  const handleMessage = async (message: InboundMessage, keptMs: number): Promise<void> => {
    // The owner may have taken somebody off the list since the message came: the core refuses and counts it.
    if (!allow.decide(message).answer) return wrapped.passOn(message);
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
    if (message.kind === "voice") {
      const heard = await answerVoice(message);
      if (heard === undefined) return;
      if ((await answerSpokenWord(heard)) || (await answerHint(heard))) return;
      await tellOfTurn(heard);
      return wrapped.passOn(heard);
    }
    if (await answerCommandOf(message, keptMs)) return;
    if (message.kind === "text") await tellOfTurn(message);
    await wrapped.passOn(message);
  };

  const lane = new Lane({
    kernel,
    channel: CHANNEL,
    lease: lease(),
    clock,
    note,
    pauseMs: options.pauseMs ?? 1_000,
    handle: async (message, keptMs) => {
      await handleMessage(message, keptMs);
      placed.delete(messageKey(message));
    },
    giveUp: async (message) => {
      await replyTo(message, say("answer_failed", languageOf(message.text ?? "")));
      placed.delete(messageKey(message));
    },
  });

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
    const mode = voices.of(message.chat_id);
    const cameAsVoice = message.reply_to !== undefined && voices.wasHeard(message.reply_to);
    const choice = answerMode(mode, cameAsVoice);
    // A transport that cannot send a sound (the library's) sends the text: the words are never lost for the sound.
    if (
      wiring === undefined ||
      choice === "text" ||
      !isRunAnswer(message.idempotency_key) ||
      !canSound(transport)
    )
      return transport.send(message, index);
    // The marker of a text reply is not spoken: the words are the answer. With `both` only the summary, the first line, is spoken; the
    // text that follows it has all of the answer, so what cannot be heard (a diff, the counts, the command) is still read.
    const words = (message.parts[index] ?? "").replace(new RegExp(`^${REPLY_PREFIX}`, "u"), "");
    // A switch that cannot be read counts as off: the text goes out in any case.
    const flags = await voiceFlags().catch(() => VoiceFlags.allOff());
    const reply = await new Voice({ program: wiring.program, flags }).reply(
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

  await cards.run();
  const running = await startChannel({
    transport: wrapped,
    gateway,
    worker,
    note,
    ...(options.pauseMs === undefined ? {} : { pauseMs: options.pauseMs }),
  });
  lane.start();
  const timer = setInterval(() => {
    void cards.run();
    void alerts.run();
  }, 1_000);
  timer.unref();
  return {
    wake: (slept_ms) => running.wake(slept_ms),
    close: async () => {
      clearInterval(timer);
      isClosing = true;
      const laneEnds = lane.close();
      await running.close();
      // A note that is being heard ends with the speech program, and stays in its lane for the next start.
      await options.voice?.program.close();
      await laneEnds;
      await cards.ended();
      await alerts.ended();
    },
  };
}
