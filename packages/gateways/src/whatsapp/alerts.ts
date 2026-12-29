/**
 * The alerts of the harness's own scheduled jobs (plan §13, R4, R40 to R43). cron decides when a message is due, holds it through the quiet
 * hours and groups it by key: that is cron's `Messages` queue, and nothing here does it again. A job whose `delivery_channel` is `ALERT_TARGET`
 * writes its messages to that target. This pass moves each message that the kernel releases into a reply to the one subscribed destination.
 *
 * The messages that the quiet hours held, and the digest of the changes the gate decided alone (`morning.ts`), go into one morning message.
 */
import { createHash } from "node:crypto";
import { type Clock, HELD_BY_QUIET_HOURS } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import type { GatewayEvent } from "../core/gateway.ts";
import { closeRow, dueRows, enqueueReply, type Row, replyKey } from "../core/outbox.ts";
import { replyOnce } from "../core/reply.ts";
import { splitAnswer } from "../core/split.ts";
import {
  dayBefore,
  localDayOf,
  MorningBook,
  type MorningState,
  morningAt,
  type Sending,
} from "./morning.ts";
import { TRAITS } from "./outgoing.ts";
import { computerZone } from "./owner-rules.ts";
import { digestLines, type ReviewPort } from "./review.ts";
import { alertsSubscription, isSubscribedAt, type Subscription } from "./subscription.ts";
import { type Language, languageOf, say } from "./words.ts";

/** What WhatsApp takes in one message, in characters, less the marker of our own reply. */
const MOST_CHARS = TRAITS.most - REPLY_PREFIX.length;

/** The outbox target of cron messages that go to the owner's WhatsApp, when the job names it as its delivery channel. */
export const ALERT_TARGET = "alert-whatsapp";

export interface AlertsOptions {
  readonly kernel: KernelClient;
  readonly appHome: string;
  readonly channel: string;
  readonly clock: Clock;
  readonly note: (event: GatewayEvent) => void;
  /** The owner's own chat, in its one spelling. Only this one gets what is the owner's own: reminders, the briefing and the digest. */
  readonly ownerChat: string;
  /** Whether the owner's file still allows this destination. It is asked at each pass: a number that was taken out gets nothing more. */
  readonly allows: (destination: string) => boolean;
  /** The jobs of the owner's reminders. */
  readonly reminderJobs: () => readonly string[];
  /** The owner's time zone: the morning comes at its 07:00. Without it, the zone of this computer. */
  readonly zone?: string;
  /** The changes of the kernel, for the digest of the morning. Without it there is no digest. */
  readonly review?: ReviewPort;
  /** The lines of the kept briefing, composed when its job is due. Without it a kept briefing is a message of its own, with no lines. */
  readonly briefing?: () => Promise<readonly string[]>;
}

export interface AlertsCount {
  readonly sent: number;
  readonly dropped: number;
}

/** The text of a message of cron: its `text`, or its lines when it is a list. Anything else is not a message this pass can send. */
function textOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { text } = payload as { readonly text?: unknown };
  if (typeof text === "string") return text;
  if (Array.isArray(text) && text.every((line) => typeof line === "string")) return text.join("\n");
  return undefined;
}

/** The job that wrote a cron message, when the payload names one. */
function jobOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { job_id } = payload as { readonly job_id?: unknown };
  return typeof job_id === "string" ? job_id : undefined;
}

/** A message that the quiet hours held, as cron tagged it. Such messages wait for the morning briefing. */
const isHeld = (payload: unknown): boolean =>
  typeof payload === "object" &&
  payload !== null &&
  (payload as { readonly held?: unknown }).held === HELD_BY_QUIET_HOURS;

/**
 * A message of the lasting program that names what waited for the owner, for example the questions that expired in a sleep. It is for the owner's
 * chat only, like the owner's reminders.
 */
const isForOwner = (payload: unknown): boolean =>
  typeof payload === "object" &&
  payload !== null &&
  (payload as { readonly for_owner?: unknown }).for_owner === true;

/** What waits for the kept briefing waits so long for one that does not come. */
const BRIEFING_WAIT_MS = 30 * 60_000;

/** One held message that the pass has read: its row and its text. */
interface Held {
  readonly row: Row;
  readonly text: string;
}

/**
 * Sends the alerts that the kernel releases to the subscribed destination. The urgent ones (cron writes them to be sent at once, as
 * `cron_paused`) go as they come. The ones that the quiet hours held go together, in the morning message, once the hold has ended, with the
 * digest of the morning when it is due. A reply is written under a key of its own before its rows are closed, so a pass that stops in between
 * writes no second reply. Without a subscription, or after its end, the message is closed and told as not wanted, and nothing is sent. The
 * same holds for a number that the owner's file does not allow any more.
 *
 * A reminder and the briefing are no alerts: the owner has asked for them in the owner's own chat, with a yes to each. So they come there
 * without a subscription, also when the alerts go to the number of somebody else, and never to that number.
 */
export async function passAlerts(options: AlertsOptions): Promise<AlertsCount> {
  const { kernel, appHome, channel, clock, note } = options;
  const zone = options.zone ?? computerZone();
  const morning = MorningBook.open(appHome);
  const { kept, fault } = subscriptionAt(appHome);
  const subscription = kept !== undefined && options.allows(kept.destination) ? kept : undefined;
  const now = clock.now().getTime();
  const isOn = subscription !== undefined && isSubscribedAt(subscription, now);
  const isOwners = subscription?.destination === options.ownerChat;
  const isOwnersOn = isOwners && isOn;
  const briefingJob = morning.state.briefing?.job_id;
  let sent = 0;
  let dropped = 0;
  // A morning message that was written and not closed yet is finished first: the same key, the same parts, the same rows. When its chat is
  // not subscribed any more it is put away unsent, and its rows are judged below like any others: they are closed there as not wanted.
  const { sending } = morning.state;
  const isOwn = sending?.is_asked_for === true && sending.chat_id === options.ownerChat;
  // One with alerts in it waits as they do, and nothing is written in its place.
  const isWaiting = sending !== undefined && fault !== undefined && !isOwn;
  if (sending !== undefined && !isWaiting) {
    const isWanted = isOwn || (isOn && subscription.destination === sending.chat_id);
    if (isWanted) await finishSending(kernel, morning, channel, clock);
    else morning.change({ sending: undefined });
  }
  const held: Held[] = [];
  const briefingRows: Row[] = [];
  const ownJobs = new Set([...options.reminderJobs(), ...(briefingJob ? [briefingJob] : [])]);
  for (const row of await dueRows(kernel, ALERT_TARGET, clock)) {
    const isAskedFor = ownJobs.has(jobOf(row.payload) ?? "");
    // Nobody knows where the alerts go, so they wait. What the owner has asked for has its place.
    if (fault !== undefined && !isAskedFor) continue;
    const isForOther = !isOwners && isForOwner(row.payload);
    const alertsTo = isOn && !isForOther ? subscription.destination : undefined;
    const to = isAskedFor ? options.ownerChat : alertsTo;
    if (to === undefined) {
      const isEnded = subscription !== undefined && !isForOther;
      const code = isEnded ? "ERR_SUBSCRIPTION_ENDED" : "ERR_NOT_SUBSCRIBED";
      note({ what: "message_refused", code, detail: row.idempotency_key });
      await closeRow(kernel, row.outbox_id);
      dropped += 1;
      continue;
    }
    const text = textOf(row.payload);
    if (text === undefined) {
      note({ what: "message_unreadable", code: "ERR_ALERT_SHAPE", detail: row.idempotency_key });
      await closeRow(kernel, row.outbox_id);
      dropped += 1;
      continue;
    }
    // The briefing is composed when its job is due: its row is closed with the message that it becomes, and never before.
    if (briefingJob !== undefined && jobOf(row.payload) === briefingJob) {
      briefingRows.push(row);
      continue;
    }
    if (isHeld(row.payload) && (!isAskedFor || isOwnersOn)) {
      held.push({ row, text });
      continue;
    }
    // An earlier pass may have written this reply and stopped before it closed the alert: the reply is not written twice.
    await replyOnce(
      kernel,
      {
        channel,
        chat_id: to,
        text,
        key: replyKey(`alert-${row.idempotency_key}`),
      },
      TRAITS,
      clock,
    );
    await closeRow(kernel, row.outbox_id);
    sent += 1;
  }
  const day = localDayOf(now, zone);
  const isBriefingDue = briefingRows.length > 0;
  /** What of a morning there is goes into one message, and without any of it there is none. */
  const compose = async (chat: string, held: readonly Held[], hasOwn: boolean): Promise<void> => {
    const { review } = options;
    const hasDigest = hasOwn && review !== undefined;
    const digest = hasDigest ? await digestOf(review, morning.state, zone, day, now) : [];
    const isBriefing = hasOwn && isBriefingDue;
    const briefing = isBriefing ? [...((await options.briefing?.()) ?? [])] : [];
    const rows = isBriefing ? briefingRows : [];
    if (held.length === 0 && digest.length === 0 && briefing.length === 0) {
      // Nothing changed and no briefing: no line and no message. The morning is still done for the day.
      for (const row of rows) await closeRow(kernel, row.outbox_id);
      morning.change({ done_day: day, window_from_ms: now });
      return;
    }
    const closing = [...held.map(({ row }) => row), ...rows];
    const isAskedFor = isBriefing && held.length === 0;
    const message = { held, digest, briefing, closing, day, digestDue: hasDigest, isAskedFor, now };
    await writeMorning(kernel, channel, chat, morning, clock, message);
    sent += held.length;
  };
  if (isBriefingDue && !isOwnersOn && !isWaiting) await compose(options.ownerChat, [], true);
  // With a kept briefing its job is the clock of the morning message, and nothing is written before the job is due or plainly does not come.
  const isWithoutBriefing =
    briefingJob === undefined || !isOwners || (!isBriefingDue && isLate(morning, day, zone, now));
  const isDue = isOwnersOn && isBriefingDue;
  const isMorning = isDue || (isWithoutBriefing && now >= morningAt(day, zone));
  const digestDue =
    options.review !== undefined &&
    isOwners &&
    isMorning &&
    (isDue || morning.state.done_day !== day);
  if (isOn && (isDue || (isWithoutBriefing && (held.length > 0 || digestDue))))
    await compose(subscription.destination, held, isDue || digestDue);
  if (fault !== undefined) throw fault;
  return { sent, dropped };
}

/** The subscription, or why its record cannot be read. */
function subscriptionAt(appHome: string): { kept?: Subscription | undefined; fault?: unknown } {
  try {
    return { kept: alertsSubscription(appHome) };
  } catch (fault) {
    if (!(fault instanceof GatewayError && fault.code === "ERR_SUBSCRIPTION")) throw fault;
    return { fault };
  }
}

/**
 * Whether the kept briefing of the day has not come for so long that what waits for it goes without it: its job can be paused or skipped, or
 * nothing runs the calendar. The time is counted from when the channel first saw it missing, so a computer that wakes up gives it its time too.
 */
function isLate(morning: MorningBook, day: string, zone: string, now: number): boolean {
  const { briefing, done_day, missing_from_ms: from } = morning.state;
  if (briefing === undefined || done_day === day) return false;
  const due = morningAt(day, zone, briefing.time);
  if (now < due) return false;
  if (from === undefined || from < due || from > now) {
    morning.change({ missing_from_ms: now });
    return false;
  }
  return now - from >= BRIEFING_WAIT_MS;
}

/**
 * The changes of the kernel that moved since the last digest window, as lines in the owner's language. The window starts at the end of the
 * last one, or at the morning of the day before for the first digest, and ends now: a change is in exactly one digest.
 */
async function digestOf(
  review: ReviewPort,
  state: MorningState,
  zone: string,
  day: string,
  now: number,
): Promise<string[]> {
  const after = state.window_from_ms ?? morningAt(dayBefore(day, zone), zone);
  const moved = await review.moved();
  return digestLines(moved, { after, until: now }, state.language ?? "en");
}

/**
 * Writes the morning message: the digest lines and the held messages in one reply. The message is written in the state first, then into the
 * outbox, then its held rows are closed, and the state is cleared. Everything after the first step is repeated by `finishSending` after a kill.
 */
async function writeMorning(
  kernel: KernelClient,
  channel: string,
  chat: string,
  morning: MorningBook,
  clock: Clock,
  {
    held,
    digest,
    briefing,
    closing,
    day,
    digestDue,
    isAskedFor,
    now,
  }: {
    readonly held: readonly Held[];
    readonly digest: readonly string[];
    readonly briefing: readonly string[];
    /** The rows that this message replaces: the held messages and the briefing's job message. */
    readonly closing: readonly Row[];
    readonly day: string;
    readonly digestDue: boolean;
    /** The briefing without an alert of anybody else in it. */
    readonly isAskedFor: boolean;
    readonly now: number;
  },
): Promise<void> {
  const blocks: string[] = [];
  const language: Language =
    digest.length > 0 || briefing.length > 0
      ? (morning.state.language ?? "en")
      : languageOf(held.map(({ text }) => text).join(" "));
  if (briefing.length > 0) blocks.push([say("briefing_head", language), ...briefing].join("\n"));
  if (digest.length > 0) blocks.push([say("digest_head", language), ...digest].join("\n"));
  if (held.length > 0) {
    const head = say("alerts_briefing", language, { count: String(held.length) });
    blocks.push([head, ...held.map(({ text }) => text)].join("\n\n"));
  }
  // The kernel takes the stored secrets out of the text before it is written down, as for any reply.
  const { text: clean } = await kernel.call("trust.redact", { text: blocks.join("\n\n") });
  // A message with the digest is named by its day and its text; one of held messages only by the keys of those, as before.
  const name =
    digest.length > 0 || briefing.length > 0
      ? `morning-${day}-${hashOf([clean])}`
      : `briefing-${hashOf(held.map(({ row }) => row.idempotency_key))}`;
  const sending: Sending = {
    day,
    key: replyKey(name),
    chat_id: chat,
    parts: splitAnswer(clean, MOST_CHARS, "characters").map((part) => `${REPLY_PREFIX}${part}`),
    rows: closing.map((row) => row.outbox_id),
    digest: digestDue || briefing.length > 0,
    window_until_ms: now,
    is_asked_for: isAskedFor,
  };
  morning.change({ sending });
  await finishSending(kernel, morning, channel, clock);
}

/**
 * Puts the written morning message into the outbox, closes the rows that it replaces, and clears the state. A message that the outbox has
 * already is the same message: its key is the same, so nothing is written twice.
 */
async function finishSending(
  kernel: KernelClient,
  morning: MorningBook,
  channel: string,
  clock: Clock,
): Promise<void> {
  const sending = morning.state.sending;
  if (sending === undefined) return;
  await enqueueReply(
    kernel,
    {
      channel,
      chat_id: sending.chat_id,
      parts: [...sending.parts],
      idempotency_key: sending.key,
    },
    clock,
  );
  for (const id of sending.rows) await closeRow(kernel, id);
  morning.change({
    ...(sending.digest ? { done_day: sending.day, window_from_ms: sending.window_until_ms } : {}),
    sending: undefined,
  });
}

/** A short name for a few values together, in the form the outbox keys have. */
function hashOf(values: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}
