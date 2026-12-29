/**
 * Reminders of the owner, from WhatsApp (plan §13 function 5, R5). The owner writes "remind me tomorrow at 9 to call Yannis" in the private
 * chat; the time is read by cron's reader, and the answer says what was understood: the text, the moment, the time zone. Nothing is saved until
 * the owner says yes in the same chat, once, to that answer. An unclear time is a question, never a guess. A saved reminder is a cron job whose
 * blueprint is a text that is sent as it is (no model runs); its messages go through the outbox like every cron message (`ALERT_TARGET`).
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  BLUEPRINT_FORMAT,
  type Clock,
  CronError,
  CronService,
  type JobLine,
  noteText,
  PhraseError,
  type Proposal,
  parseBlueprint,
  type QuietHours,
  quietUntil,
  readSchedule,
  Zone,
} from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { ALERT_TARGET } from "./alerts.ts";
import {
  BRIEFING_TEXT,
  type BriefingAsk,
  briefingAskOf,
  expressionOf,
  timeOf,
} from "./briefing.ts";
import { canonicalId } from "./identity.ts";
import { isObject, KeptFile } from "./kept.ts";
import { MorningBook } from "./morning.ts";
import { inside } from "./paths.ts";
import { alertsSubscription, isSubscribedAt, type Subscription } from "./subscription.ts";
import { type Language, say } from "./words.ts";

/** A proposal that waits for the yes of the owner. A yes after this long is no yes to it. */
export const YES_WINDOW_MS = 60 * 60_000;
/** The quiet hours of the owner for reminders: 22:00 to 07:00 in the zone of the owner. */
export const REMINDER_QUIET: QuietHours = { start_local: "22:00", end_local: "07:00" };
/** The longest text that a reminder keeps as its name. */
const NAME_LENGTH = 60;

export interface PendingReminder {
  readonly chat_id: string;
  readonly proposal: Proposal;
  readonly offered_ms: number;
  /** A briefing waits for the yes like a reminder does; `time` is its time of day (HH:MM). Without `purpose` it is a reminder. */
  readonly purpose?: "briefing";
  readonly time?: string;
}

export interface SavedReminder {
  readonly job_id: string;
  readonly name: string;
  readonly chat_id: string;
  readonly saved_ms: number;
}

/** The answer that was given to one message of the owner, so that the same message gets the same words. */
interface AnsweredMessage {
  readonly key: string;
  readonly text: string;
}

/** The most answers that are kept; an older message than these is not answered again. */
const KEPT_ANSWERS = 500;

export interface Reminders {
  readonly pending: readonly PendingReminder[];
  readonly saved: readonly SavedReminder[];
  readonly answered: readonly AnsweredMessage[];
}

/** One answer, and what it changes in the book. Both are written together. */
export interface Settled {
  readonly text: string;
  readonly change?: (book: Reminders) => Reminders;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isPending = (value: unknown): boolean =>
  isObject(value) &&
  isText(value.chat_id) &&
  typeof value.offered_ms === "number" &&
  isObject(value.proposal) &&
  isObject(value.proposal.job) &&
  Array.isArray(value.proposal.next) &&
  Array.isArray(value.proposal.next_utc);
const isSaved = (value: unknown): boolean =>
  isObject(value) && isText(value.job_id) && isText(value.name) && isText(value.chat_id);
const isAnswered = (value: unknown): boolean =>
  isObject(value) && isText(value.key) && isText(value.text);

/** The book of a file. One with anything else in its lists is damaged as a whole: what is lost has to be told, and not left out quietly. */
function bookOf(value: unknown): Reminders | undefined {
  if (!isObject(value)) return undefined;
  const { pending, saved, answered = [] } = value;
  const isBook =
    Array.isArray(pending) &&
    pending.every(isPending) &&
    Array.isArray(saved) &&
    saved.every(isSaved) &&
    Array.isArray(answered) &&
    answered.every(isAnswered);
  return isBook ? ({ pending, saved, answered } as Reminders) : undefined;
}

/** The answer of one chat waits for a yes. A newer answer of the same chat replaces the older one. */
const offered =
  (entry: PendingReminder) =>
  (book: Reminders): Reminders => ({
    ...book,
    pending: [...book.pending.filter((item) => item.chat_id !== entry.chat_id), entry],
  });

/** Nothing of the chat waits for a yes any more. A job that the yes has saved is kept with the ones before it. */
const taken =
  (chatId: string, saved?: SavedReminder) =>
  (book: Reminders): Reminders => ({
    ...book,
    pending: book.pending.filter((item) => item.chat_id !== chatId),
    saved:
      saved === undefined || book.saved.some((item) => item.job_id === saved.job_id)
        ? book.saved
        : [...book.saved, saved],
  });

/** The reminders of this program: the answers waiting for a yes, and the jobs that were saved. */
export class ReminderBook {
  readonly #kept: KeptFile<Reminders>;
  /** The answers that are being made now, by message key: a message that comes again while its answer is made waits for it. */
  readonly #running = new Map<string, Promise<string>>();

  private constructor(kept: KeptFile<Reminders>) {
    this.#kept = kept;
    kept.read();
  }

  /** The book of an app home. After a damaged file it starts empty: the jobs that were saved are in the kernel, and they are not touched. */
  static open(appHome: string): ReminderBook {
    const empty: Reminders = { pending: [], saved: [], answered: [] };
    return new ReminderBook(new KeptFile(inside(appHome, "reminders.json"), bookOf, empty));
  }

  /** The name of a damaged file that was put beside, so that the owner can be told. */
  get damaged(): string | undefined {
    return this.#kept.damaged;
  }

  get pending(): readonly PendingReminder[] {
    return this.#kept.read().pending;
  }

  get saved(): readonly SavedReminder[] {
    return this.#kept.read().saved;
  }

  /**
   * The answer to one message of the owner, given once. A message that comes again gets the same words, and a message that comes while its
   * answer is still being made waits for that answer. The answer is written together with what it changes.
   */
  async answerOnce(key: string, make: () => Promise<Settled>): Promise<string> {
    const earlier = this.#kept.read().answered.find((item) => item.key === key);
    if (earlier !== undefined) return earlier.text;
    const running = this.#running.get(key);
    if (running !== undefined) return running;
    const started = make()
      .then(({ text, change = (book) => book }) => {
        this.#kept.change((now) => {
          const book = change(now);
          return { ...book, answered: [...book.answered, { key, text }].slice(-KEPT_ANSWERS) };
        });
        return text;
      })
      .finally(() => this.#running.delete(key));
    this.#running.set(key, started);
    return started;
  }

  /** Whether the message with this key has its answer in this book. */
  hasAnswered(key: string): boolean {
    return this.#kept.read().answered.some((item) => item.key === key);
  }
}

/**
 * The command ID of the save of one offer: the chat, the moment of the offer and what was offered. The same yes, said again, has the same ID,
 * so the kernel gives back the job that the first yes saved; two offers with other content never share an ID.
 */
export const saveCommandOf = (chatId: string, waiting: PendingReminder): string =>
  `reminder-${createHash("sha256")
    .update(`${chatId} ${waiting.offered_ms} ${JSON.stringify(waiting.proposal)}`)
    .digest("hex")
    .slice(0, 32)}`;

/** What the owner asked, read from a message: a reminder, a list, a stop, or a yes. Undefined for any other text. */
export type ReminderAsk =
  | { readonly kind: "remind"; readonly text: string }
  | { readonly kind: "list" }
  | { readonly kind: "stop"; readonly name: string }
  | { readonly kind: "yes" };

/** The words without their accents and in lower case, for reading a request whatever its spelling. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function askOf(text: string): ReminderAsk | undefined {
  const value = plain(text);
  const words = text.trim().split(/\s+/u);
  if (/^(ναι|yes|y|ν)$/u.test(value)) return { kind: "yes" };
  if (/^(θυμισε μου|remind me) /u.test(value))
    return { kind: "remind", text: words.slice(2).join(" ") };
  if (
    /^(δειξε τις υπενθυμισεις μου|δες τις υπενθυμισεις μου|list my reminders|show my reminders)$/u.test(
      value,
    )
  )
    return { kind: "list" };
  const stop =
    /^(σταματα την υπενθυμιση|σταματησε την υπενθυμιση|stop the reminder|cancel the reminder) (.+)$/u.exec(
      value,
    );
  if (stop !== null) return { kind: "stop", name: stop[2] ?? "" };
  return undefined;
}

export interface ReminderOptions {
  readonly kernel: KernelClient;
  readonly appHome: string;
  readonly clock: Clock;
  readonly book: ReminderBook;
  /** The time zone of the owner, by its name, such as Europe/Athens. */
  readonly zone: string;
  readonly chatId: string;
  readonly channel: string;
  /** The ID of the owner's message, from the channel: a message with this ID is answered once. */
  readonly messageKey: string;
}

/**
 * Whether a message of the owner is one for the reminders. A yes is one only when something waits for it, or when this very message was
 * answered here before: any other yes is a word of the owner for the core.
 */
export function isForReminders(options: ReminderOptions, text: string): boolean {
  if (briefingAskOf(text) !== undefined) return true;
  const ask = askOf(text);
  if (ask === undefined) return false;
  if (ask.kind !== "yes") return true;
  const { book, chatId, messageKey } = options;
  return (
    book.pending.some((item) => item.chat_id === chatId) ||
    book.hasAnswered(`${chatId}|${messageKey}`)
  );
}

/** The answer to one of the owner's reminder requests, as `isForReminders` knows them. The same message gets the same words again. */
export function reminderAnswer(
  options: ReminderOptions,
  text: string,
  language: Language,
): Promise<string> {
  return options.book.answerOnce(`${options.chatId}|${options.messageKey}`, () =>
    settle(options, text, language),
  );
}

async function settle(
  options: ReminderOptions,
  text: string,
  language: Language,
): Promise<Settled> {
  const service = new CronService({
    call: options.kernel.call.bind(options.kernel),
    clock: options.clock,
  });
  const briefing = briefingAskOf(text);
  if (briefing !== undefined) return briefingAnswer(options, service, briefing, language);
  const ask = askOf(text);
  switch (ask?.kind) {
    case "yes":
      return yesOf(options, service, language);
    case "list": {
      const lines = (await activeOf(options, service)).map((line) => `${line.name} · ${line.next}`);
      return {
        text:
          lines.length === 0
            ? say("reminder_list_none", language)
            : say("reminder_list", language, { lines: lines.join("\n") }),
      };
    }
    case "stop":
      return { text: await stopOf(options, service, ask.name, language) };
    case "remind":
      return offerOf(options, service, ask.text, language);
    default:
      throw new GatewayError("ERR_REMINDER_COMMAND", "the text asks for no reminder");
  }
}

/** Whether the alerts of this chat are on until this moment: a reminder reaches the chat only while they are (R44). */
function reaches(options: ReminderOptions, firstUtc: string | undefined): boolean {
  let subscription: Subscription | undefined;
  try {
    subscription = alertsSubscription(options.appHome);
  } catch (error) {
    // intentionally ignored: with a record that cannot be read no reminder comes, and the answer below says what to send.
    if (!(error instanceof GatewayError)) throw error;
  }
  const until = Math.max(options.clock.now().getTime(), Date.parse(firstUtc ?? "") || 0);
  return (
    subscription !== undefined &&
    subscription.destination === canonicalId(options.chatId) &&
    isSubscribedAt(subscription, until)
  );
}

/**
 * The yes of the owner to what was offered. The job is saved in the kernel first, and then one write of the book takes the offer away, keeps
 * the job and has the answer. After a stop between the two the same yes finds its job by its name, which no other job had at the offer.
 */
async function yesOf(
  options: ReminderOptions,
  service: CronService,
  language: Language,
): Promise<Settled> {
  const { book, chatId, clock } = options;
  const waiting = book.pending.find((item) => item.chat_id === chatId);
  const expired: Settled = { text: say("reminder_expired", language), change: taken(chatId) };
  if (waiting === undefined) return expired;
  const { job, next, next_utc } = waiting.proposal;
  const found = (await service.list()).find((line) => line.name === job.name);
  // Somebody has given this name to another job since: nothing is saved, and the owner asks once more.
  if (found !== undefined && !isDeepStrictEqual(found.job?.trigger, job.trigger))
    return { text: say("reminder_not_saved", language), change: taken(chatId) };
  let saved = found?.job_id;
  if (saved === undefined) {
    if (clock.now().getTime() - waiting.offered_ms > YES_WINDOW_MS) return expired;
    try {
      saved = (await service.save(waiting.proposal, saveCommandOf(chatId, waiting))).job_id;
    } catch (error) {
      // The moment that was shown has gone by since. It is asked for again, and nothing was saved.
      if (error instanceof CronError && error.code === "ERR_CRON_PROPOSAL_OLD") return expired;
      throw error;
    }
  }
  const isReached = reaches(options, next_utc[0]);
  if (waiting.purpose === "briefing") {
    await takeOver(options, service, saved, waiting.time ?? "08:00");
    return {
      text: say(isReached ? "briefing_kept" : "briefing_kept_unsubscribed", language, {
        time: waiting.time ?? "",
      }),
      change: taken(chatId),
    };
  }
  return {
    text: say(isReached ? "reminder_kept" : "reminder_kept_unsubscribed", language, {
      first: next[0] ?? "",
    }),
    change: taken(chatId, {
      job_id: saved,
      name: job.name,
      chat_id: chatId,
      saved_ms: clock.now().getTime(),
    }),
  };
}

/** The reminders of this chat that will still come. One that has come, or that was stopped, is not in the list any more. */
async function activeOf(options: ReminderOptions, service: CronService): Promise<JobLine[]> {
  const mine = new Set(
    options.book.saved.filter((item) => item.chat_id === options.chatId).map((item) => item.job_id),
  );
  if (mine.size === 0) return [];
  return (await service.list()).filter((line) => mine.has(line.job_id) && line.next !== null);
}

async function stopOf(
  options: ReminderOptions,
  service: CronService,
  name: string,
  language: Language,
): Promise<string> {
  const active = await activeOf(options, service);
  const wanted = plain(name);
  const exact = active.filter((line) => plain(line.name) === wanted);
  const matches =
    exact.length > 0 ? exact : active.filter((line) => plain(line.name).includes(wanted));
  const [match] = matches;
  if (match === undefined) return say("reminder_stop_none", language);
  if (matches.length > 1)
    return say("reminder_stop_which", language, {
      names: matches.map((line) => line.name).join(", "),
    });
  await service.pause(match.job_id);
  return say("reminder_stopped", language, { name: match.name });
}

/** What a phone puts into a text and nobody sees. A name of a job may not have it. The two that join the parts of an emoji stay. */
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A name that no job has. The kernel keeps each name once, also of a reminder that has come long ago, and a person says the same words again. */
async function freeName(service: CronService, wanted: string): Promise<string> {
  const names = new Set((await service.list()).map((line) => line.name));
  const seen = wanted.replace(UNSEEN, "").normalize("NFC").trim() || "reminder";
  const cut = (most: number): string => [...seen].slice(0, most).join("").trim();
  let name = cut(NAME_LENGTH);
  for (let n = 2; names.has(name); n += 1) {
    const mark = ` (${n})`;
    name = `${cut(NAME_LENGTH - mark.length)}${mark}`;
  }
  return name;
}

/** The shown answer for a request: what was understood, and the question for the yes. A time that cannot be read is asked again. */
async function offerOf(
  options: ReminderOptions,
  service: CronService,
  text: string,
  language: Language,
): Promise<Settled> {
  const zone = new Zone(options.zone);
  const now = options.clock.now().getTime();
  const past: Settled = { text: say("reminder_past", language) };
  const unclear: Settled = { text: say("reminder_unclear", language) };
  // A day that is over, named in words, is asked about and never moved to the next day by the reader.
  if (/(^|\s)(χθες|προχθες|yesterday)(\s|$)/u.test(plain(text))) return past;
  let reading: ReturnType<typeof readSchedule>;
  try {
    reading = readSchedule(text, { now, zone });
  } catch (error) {
    if (error instanceof PhraseError)
      return error.reason === "no_time" ? unclear : { text: `${unclear.text}\n${error.message}` };
    throw error;
  }
  const what = reading.rest.trim();
  if (what === "") return unclear;
  const name = await freeName(service, what);
  let proposal: Proposal;
  try {
    const base = {
      name,
      trigger: reading.trigger,
      timezone: zone.name,
      does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: what }),
      delivery_channel: ALERT_TARGET,
    };
    // The moment that the owner named is kept as it is. Quiet hours hold the reminder unless that very time is in them.
    const named = service.propose({ ...base, quiet_hours: null });
    const first = named.next_utc[0];
    if (first === undefined) return past;
    const isQuiet = quietUntil(REMINDER_QUIET, zone, Date.parse(first)) !== null;
    proposal = isQuiet ? named : service.propose({ ...base, quiet_hours: REMINDER_QUIET });
  } catch (error) {
    if (error instanceof CronError && error.code === "ERR_CRON_NEVER") return past;
    throw error;
  }
  const notes = [
    ...reading.notes.map((note) => noteText(note, language === "el" ? "el" : "en")),
    ...proposal.notes,
  ].filter((note) => note !== "");
  return {
    text: say("reminder_offer", language, {
      what,
      schedule: proposal.schedule,
      first: proposal.next[0] ?? "",
      zone: zone.name,
      notes: notes.join(" "),
    }),
    change: offered({ chat_id: options.chatId, proposal, offered_ms: now }),
  };
}

/**
 * The owner's request for the briefing: `off` pauses the saved one, and a time is offered like a reminder, to be kept by a yes in the same
 * chat. The offer names the time, the zone and the first day it runs.
 */
async function briefingAnswer(
  options: ReminderOptions,
  service: CronService,
  ask: BriefingAsk | "unclear",
  language: Language,
): Promise<Settled> {
  if (ask === "unclear") return { text: say("briefing_unclear", language) };
  if (ask.kind === "off") {
    const morning = MorningBook.open(options.appHome);
    const current = morning.state.briefing;
    if (current === undefined) return { text: say("briefing_off_none", language) };
    await service.pause(current.job_id);
    morning.setBriefing(undefined);
    return { text: say("briefing_off", language) };
  }
  const zone = new Zone(options.zone);
  const time = timeOf(ask.hour, ask.minute);
  const proposal = service.propose({
    name: await freeName(service, "briefing"),
    trigger: { kind: "cron_expression", expression: expressionOf(ask.hour, ask.minute) },
    timezone: zone.name,
    does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: BRIEFING_TEXT }),
    delivery_channel: ALERT_TARGET,
    quiet_hours: null,
  });
  return {
    text: say("briefing_offer", language, {
      time,
      zone: zone.name,
      first: proposal.next[0] ?? "",
    }),
    change: offered({
      chat_id: options.chatId,
      proposal,
      offered_ms: options.clock.now().getTime(),
      purpose: "briefing",
      time,
    }),
  };
}

/** The new briefing takes the place of the one before, which is paused: the morning message finds its time in the state of the morning. */
async function takeOver(
  options: ReminderOptions,
  service: CronService,
  jobId: string,
  time: string,
): Promise<void> {
  const morning = MorningBook.open(options.appHome);
  const previous = morning.state.briefing;
  if (previous !== undefined && previous.job_id !== jobId) await service.pause(previous.job_id);
  morning.setBriefing({ job_id: jobId, time });
}
