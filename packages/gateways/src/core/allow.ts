/**
 * Who may be answered (plan §13 "Authority", H15). The list comes from the configuration that the owner wrote, and it is checked when it is
 * read: a rule that nobody can fulfil, or that everybody fulfils, is an error and no rule. No text of a message can change it. An unknown
 * sender gets no answer at all, and is counted without a name.
 */
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "./errors.ts";
import { closeRow } from "./outbox.ts";
import type { InboundMessage } from "./types.ts";

export interface ChannelRules {
  /** The IDs of the senders that may be answered. */
  readonly allowed_senders: readonly string[];
  /** Groups are off unless the owner turns them on. */
  readonly groups_enabled: boolean;
  /** The groups that are opted in, one by one. */
  readonly allowed_groups: readonly string[];
  /** The word that a group message needs, to be answered. */
  readonly mention: string;
  /** So many messages are answered in one minute. The others wait for the next one. */
  readonly max_replies_per_minute: number;
}

export type Refusal =
  | "unknown_channel"
  | "unknown_sender"
  | "group_not_enabled"
  | "group_not_opted_in"
  | "group_needs_mention"
  | "own_message_to_others"
  | "malformed";

export type Decision =
  { readonly answer: true } | { readonly answer: false; readonly reason: Refusal };

const FIELDS = [
  "allowed_senders",
  "groups_enabled",
  "allowed_groups",
  "mention",
  "max_replies_per_minute",
];
const ONE_WORD = /^[^\s\p{Cc}\p{Cf}]{1,200}$/u;
const MOST_REPLIES = 600;

/** Checks the rules of one channel. The errors name the field and never its value: it may be the number of a person. */
export function checkRules(channel: string, value: unknown): ChannelRules {
  const wrong = (why: string): GatewayError =>
    new GatewayError("ERR_CHANNEL_RULES", `the rules of ${channel}: ${why}`);
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw wrong("they are an object");
  const rules = value as Record<string, unknown>;
  if (Object.keys(rules).some((key) => !FIELDS.includes(key)))
    throw wrong(`only ${FIELDS.join(", ")} are known here`);
  const listOf = (name: string): readonly string[] => {
    const list = rules[name];
    if (!Array.isArray(list) || !list.every((id) => typeof id === "string" && ONE_WORD.test(id)))
      throw wrong(`${name} is a list of IDs, each of them one word`);
    return Object.freeze([...(list as string[])]);
  };
  const { groups_enabled, mention, max_replies_per_minute: most } = rules;
  if (typeof groups_enabled !== "boolean") throw wrong("groups_enabled is true or false");
  if (typeof mention !== "string" || !ONE_WORD.test(mention) || !/[\p{L}\p{N}]/u.test(mention))
    throw wrong("mention is one word: without one every message of a group would be answered");
  if (typeof most !== "number" || !Number.isInteger(most) || most < 1 || most > MOST_REPLIES)
    throw wrong(`max_replies_per_minute is a whole number from 1 to ${MOST_REPLIES}`);
  return Object.freeze({
    allowed_senders: listOf("allowed_senders"),
    groups_enabled,
    allowed_groups: listOf("allowed_groups"),
    mention,
    max_replies_per_minute: most,
  });
}

/** The mention as a word of its own. `@bot` is in "ask @Bot, please" and neither in `@bottle` nor in a mail address. */
function alone(mention: string): string {
  const word = mention.normalize("NFC").replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  return `(?<![\\p{L}\\p{N}\\p{M}_@.-])${word}(?![\\p{L}\\p{N}\\p{M}_]|[.-][\\p{L}\\p{N}_])`;
}

const mentions = (text: string, mention: string): boolean =>
  new RegExp(alone(mention), "iu").test(text.normalize("NFC"));

/** Around a mention stand spaces, signs, emoji and marks that nobody sees. What is said begins with a letter, a digit, a tag or a name. */
const BETWEEN = "[^\\p{L}\\p{N}#@]*";

/** The text in parts: how it begins, and what follows each mention. The mention calls the assistant and is no part of the wish. */
export function partsAround(text: string, mention: string | undefined): string[] {
  const whole = text.normalize("NFC");
  const parts = mention === undefined ? [whole] : whole.split(new RegExp(alone(mention), "iu"));
  return parts.map((part) => part.replace(new RegExp(`^${BETWEEN}`, "u"), ""));
}

export class Allowlist {
  readonly #rules: ReadonlyMap<string, ChannelRules>;

  constructor(rules: Readonly<Record<string, unknown>>) {
    // The check makes a copy, so that nothing that holds the original can change the list later.
    this.#rules = new Map(
      Object.entries(rules).map(([channel, rule]) => [channel, checkRules(channel, rule)]),
    );
  }

  rulesOf(channel: string): ChannelRules | undefined {
    return this.#rules.get(channel);
  }

  decide(message: InboundMessage): Decision {
    const rule = this.#rules.get(message.channel);
    if (rule === undefined) return { answer: false, reason: "unknown_channel" };
    if (!rule.allowed_senders.includes(message.sender_id))
      return { answer: false, reason: "unknown_sender" };
    if (message.chat_kind === "private") {
      // The harness can be connected to the account of the owner. Then it sees what they write to others, and has nothing to say there.
      if (message.sender_id === message.account && message.chat_id !== message.account)
        return { answer: false, reason: "own_message_to_others" };
      return { answer: true };
    }
    if (!rule.groups_enabled) return { answer: false, reason: "group_not_enabled" };
    if (!rule.allowed_groups.includes(message.chat_id))
      return { answer: false, reason: "group_not_opted_in" };
    if (!mentions(message.text ?? "", rule.mention))
      return { answer: false, reason: "group_needs_mention" };
    return { answer: true };
  }
}

const REMEMBERED = 2_000;

/**
 * Counts the messages that got no answer. Strangers decide how many there are, so they must not decide how much is written: of one reason
 * and one day only the 1st, 2nd, 4th, 8th … is a row, at most twenty or so. The row says the reason, the day and "so many at least", and
 * nothing about the sender, the chat or the text. Nothing is sent for it, so it is closed at once.
 */
export class RefusalCount {
  readonly #kernel: KernelClient;
  readonly #clock: Clock;
  readonly #counts = new Map<string, number>();
  readonly #seen = new Set<string>();

  constructor(kernel: KernelClient, clock: Clock) {
    this.#kernel = kernel;
    this.#clock = clock;
  }

  /** `key` names the message, so that a second copy counts once. */
  async add(channel: string, reason: Refusal, key: string): Promise<void> {
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    // The oldest is forgotten first: a set keeps the order in which its members came.
    for (const old of this.#seen) {
      if (this.#seen.size <= REMEMBERED) break;
      this.#seen.delete(old);
    }
    const now = this.#clock.now().toISOString();
    const day = now.slice(0, 10);
    const of = `${channel}:${reason}:${day}`;
    const count = (this.#counts.get(of) ?? 0) + 1;
    for (const old of this.#counts.keys()) if (!old.endsWith(day)) this.#counts.delete(old);
    this.#counts.set(of, count);
    if (!Number.isInteger(Math.log2(count))) return;
    const { outbox } = await this.#kernel.call("ledger.outbox_enqueue", {
      target: `gateway-refused/${channel}`,
      key: `refused:${of}:${count}`,
      payload: { reason, day, at_least: count },
      next_retry_utc: `${day}T00:00:00.000Z`,
    });
    if (outbox.state === "pending") await closeRow(this.#kernel, outbox.outbox_id);
  }
}
