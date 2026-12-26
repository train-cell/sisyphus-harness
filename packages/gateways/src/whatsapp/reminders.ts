/**
 * Reminders of the owner, from WhatsApp (plan §13 function 5, R5). The owner writes "remind me tomorrow at 9 to call Yannis" in the private
 * chat; the time is read by cron's reader, and the answer says what was understood: the text, the moment, the time zone. Nothing is saved until
 * the owner says yes in the same chat, once, to that answer. An unclear time is a question, never a guess. A saved reminder is a cron job whose
 * blueprint is a text that is sent as it is (no model runs); its messages go through the outbox like every cron message (`ALERT_TARGET`).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import {
  BLUEPRINT_FORMAT,
  type Clock,
  CronError,
  CronService,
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
import { MorningBook } from "./morning.ts";
import { inside } from "./paths.ts";
import { alertsSubscription } from "./subscription.ts";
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
  key: string;
  text: string;
}

/** The most answers that are kept; an older message than these is not answered again. */
const KEPT_ANSWERS = 500;

interface Book {
  pending: PendingReminder[];
  saved: SavedReminder[];
  answered?: AnsweredMessage[];
}

const emptyBook = (): Book => ({ pending: [], saved: [], answered: [] });

/** The book of a file's text, or undefined when the text is not one: a half line, or a list or a value in place of the object. */
function bookOf(text: string): Book | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // intentionally fixed: a text that is no JSON has no book; the caller keeps that file beside and tells the owner once.
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const { pending = [], saved = [], answered = [] } = parsed as Record<string, unknown>;
  if (!Array.isArray(pending) || !Array.isArray(saved) || !Array.isArray(answered))
    return undefined;
  return {
    pending: pending as PendingReminder[],
    saved: saved as SavedReminder[],
    answered: answered as AnsweredMessage[],
  };
}

/** A name beside the file that no file has yet, so a damaged file is never written over. */
function asideOf(file: string): string {
  const stamp = Date.now();
  for (let n = 0; ; n += 1) {
    const aside = n === 0 ? `${file}.damaged-${stamp}` : `${file}.damaged-${stamp}-${n}`;
    if (!existsSync(aside)) return aside;
  }
}

/** The reminders of this program: the answers waiting for a yes, and the jobs that were saved. The file is written as a whole. */
export class ReminderBook {
  readonly #file: string;
  #book: Book;
  /** The answers that are being made now, by message key: a message that comes again while its answer is made waits for it. */
  readonly #running = new Map<string, Promise<string>>();

  /** The name of the damaged file that was kept beside when the book was opened; undefined when the file was sound or missing. */
  readonly damaged: string | undefined;

  private constructor(file: string, book: Book, damaged: string | undefined) {
    this.#file = file;
    this.#book = book;
    this.damaged = damaged;
  }

  /**
   * The book of the file. A damaged file (a half line, a list in place of the object) is kept beside under another name, and the book starts
   * empty: the jobs that were saved are in the kernel, and they are not touched. `damaged` names the kept file, so the owner can be told.
   */
  static open(appHome: string): ReminderBook {
    const file = inside(appHome, "reminders.json");
    if (!existsSync(file)) return new ReminderBook(file, emptyBook(), undefined);
    const book = bookOf(readFileSync(file, "utf8"));
    if (book !== undefined) return new ReminderBook(file, book, undefined);
    const aside = asideOf(file);
    renameSync(file, aside);
    return new ReminderBook(file, emptyBook(), basename(aside));
  }

  get pending(): readonly PendingReminder[] {
    return this.#book.pending;
  }

  get saved(): readonly SavedReminder[] {
    return this.#book.saved;
  }

  #write(next: Book): void {
    this.#book = next;
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, this.#file);
  }

  /** The answer of one chat waits for a yes. A newer answer of the same chat replaces the older one. */
  offer(entry: PendingReminder): void {
    this.#write({
      ...this.#book,
      pending: [...this.#book.pending.filter((item) => item.chat_id !== entry.chat_id), entry],
    });
  }

  /**
   * The answer to one message of the owner, given once. A message that comes again gets the same words, and a message that comes while its
   * answer is still being made waits for that answer.
   */
  async answerOnce(key: string, make: () => Promise<string>): Promise<string> {
    const earlier = (this.#book.answered ?? []).find((item) => item.key === key);
    if (earlier !== undefined) return earlier.text;
    const running = this.#running.get(key);
    if (running !== undefined) return running;
    const started = make()
      .then((text) => {
        this.#write({
          ...this.#book,
          answered: [...(this.#book.answered ?? []), { key, text }].slice(-KEPT_ANSWERS),
        });
        return text;
      })
      .finally(() => this.#running.delete(key));
    this.#running.set(key, started);
    return started;
  }

  /** Whether the message with this key has its answer in this book. */
  hasAnswered(key: string): boolean {
    return (this.#book.answered ?? []).some((item) => item.key === key);
  }

  /** Takes the answer of a chat out of the waiting ones, and gives it. Once only. */
  takePending(chatId: string): PendingReminder | undefined {
    const found = this.#book.pending.find((item) => item.chat_id === chatId);
    if (found !== undefined)
      this.#write({
        ...this.#book,
        pending: this.#book.pending.filter((item) => item !== found),
      });
    return found;
  }

  /** A saved job is written once: a yes that is said again after a crash finds its job here, and gives it back without a second line. */
  remember(entry: SavedReminder): void {
    if (this.#book.saved.some((item) => item.job_id === entry.job_id)) return;
    this.#write({ ...this.#book, saved: [...this.#book.saved, entry] });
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

/** The answer to one of the owner's reminder requests, as `isForReminders` knows them. */
export async function reminderAnswer(
  options: ReminderOptions,
  text: string,
  language: Language,
): Promise<string> {
  const service = new CronService({
    call: options.kernel.call.bind(options.kernel),
    clock: options.clock,
  });
  const briefing = briefingAskOf(text);
  if (briefing !== undefined) return briefingAnswer(options, service, briefing, language);
  const ask = askOf(text);
  if (ask === undefined)
    throw new GatewayError("ERR_REMINDER_COMMAND", "the text asks for no reminder");
  const { book, chatId } = options;
  if (ask.kind === "yes") {
    // The answer is given once per message: a yes that comes again gets the same words, and it never becomes a task.
    return book.answerOnce(`${chatId}|${options.messageKey}`, async () => {
      const waiting = book.pending.find((item) => item.chat_id === chatId);
      if (waiting === undefined) return say("reminder_expired", language);
      if (options.clock.now().getTime() - waiting.offered_ms > YES_WINDOW_MS) {
        book.takePending(chatId);
        return say("reminder_expired", language);
      }
      try {
        if (waiting.purpose === "briefing")
          return await keepBriefing(options, service, waiting, language);
        const job = await service.save(waiting.proposal, saveCommandOf(chatId, waiting));
        book.remember({
          job_id: job.job_id,
          name: job.name,
          chat_id: chatId,
          saved_ms: options.clock.now().getTime(),
        });
        // The waiting answer goes only after the save: a failure before it leaves the answer waiting, and it is never lost.
        book.takePending(chatId);
        // A reminder reaches the chat only while the chat is subscribed to the alerts (R44): the owner is told when it is not.
        const subscription = alertsSubscription(options.appHome);
        const subscribed =
          subscription !== undefined &&
          subscription.destination === canonicalId(chatId) &&
          Date.parse(subscription.until_utc) > options.clock.now().getTime();
        return say(subscribed ? "reminder_kept" : "reminder_kept_unsubscribed", language, {
          first: waiting.proposal.next[0] ?? "",
        });
      } catch (error) {
        if (error instanceof CronError)
          return say("reminder_not_saved", language, { reason: error.code });
        throw error;
      }
    });
  }
  if (ask.kind === "list") {
    const lines = await savedLines(service, book, chatId);
    return lines.length === 0
      ? say("reminder_list_none", language)
      : say("reminder_list", language, { lines: lines.join("\n") });
  }
  if (ask.kind === "stop") {
    const matches = book.saved.filter(
      (item) =>
        item.chat_id === chatId && plain(item.name).includes(plain(ask.name)) && ask.name !== "",
    );
    if (matches.length === 0) return say("reminder_stop_none", language);
    if (matches.length > 1)
      return say("reminder_stop_which", language, {
        names: matches.map((item) => item.name).join(", "),
      });
    const [match] = matches;
    if (match === undefined) return say("reminder_stop_none", language);
    await service.pause(match.job_id);
    return say("reminder_stopped", language, { name: match.name });
  }
  // The same request, said again after a crash, gets the same offer and keeps its first moment: a new offer would have a new save ID, and
  // the name of the saved job would then clash with the one the first save made.
  return book.answerOnce(`${chatId}|${options.messageKey}`, () =>
    offerOf(options, service, ask.text, language),
  );
}

/** The shown answer for a request: what was understood, and the question for the yes. A time that cannot be read is asked again. */
async function offerOf(
  options: ReminderOptions,
  service: CronService,
  text: string,
  language: Language,
): Promise<string> {
  const zone = new Zone(options.zone);
  const now = options.clock.now().getTime();
  // A day that is over, named in words, is asked about and never moved to the next day by the reader.
  if (/(^|\s)(χθες|προχθες|yesterday)(\s|$)/u.test(plain(text)))
    return say("reminder_past", language);
  let reading: ReturnType<typeof readSchedule>;
  try {
    reading = readSchedule(text, { now, zone });
  } catch (error) {
    if (error instanceof PhraseError) return say("reminder_unclear", language);
    throw error;
  }
  const what = reading.rest.trim();
  if (what === "") return say("reminder_unclear", language);
  const name = what.slice(0, NAME_LENGTH);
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
    if (first === undefined) return say("reminder_past", language);
    const isQuiet = quietUntil(REMINDER_QUIET, zone, Date.parse(first)) !== null;
    proposal = isQuiet ? named : service.propose({ ...base, quiet_hours: REMINDER_QUIET });
  } catch (error) {
    if (error instanceof CronError && error.code === "ERR_CRON_NEVER")
      return say("reminder_past", language);
    throw error;
  }
  options.book.offer({ chat_id: options.chatId, proposal, offered_ms: now });
  const notes = [
    ...reading.notes.map((note) => noteText(note, language === "el" ? "el" : "en")),
    ...proposal.notes,
  ].filter((note) => note !== "");
  return say("reminder_offer", language, {
    what,
    schedule: proposal.schedule,
    first: proposal.next[0] ?? "",
    zone: zone.name,
    notes: notes.join(" "),
  });
}

/** The reminders of this chat that are still saved, as the lines of a list: the name and the next moment. */
async function savedLines(
  service: CronService,
  book: ReminderBook,
  chatId: string,
): Promise<string[]> {
  const mine = book.saved.filter((item) => item.chat_id === chatId);
  if (mine.length === 0) return [];
  const lines = await service.list();
  return mine.map((item) => {
    const line = lines.find((entry) => entry.job_id === item.job_id);
    return `${item.name} · ${line?.state ?? "gone"}${line?.next ? ` · ${line.next}` : ""}`;
  });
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
): Promise<string> {
  if (ask === "unclear") return say("briefing_unclear", language);
  const morning = MorningBook.open(options.appHome);
  if (ask.kind === "off") {
    const current = morning.state.briefing;
    if (current === undefined) return say("briefing_off_none", language);
    await service.pause(current.job_id);
    morning.setBriefing(undefined);
    return say("briefing_off", language);
  }
  const zone = new Zone(options.zone);
  const time = timeOf(ask.hour, ask.minute);
  const proposal = service.propose({
    name: "briefing",
    trigger: { kind: "cron_expression", expression: expressionOf(ask.hour, ask.minute) },
    timezone: zone.name,
    does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: BRIEFING_TEXT }),
    delivery_channel: ALERT_TARGET,
    quiet_hours: null,
  });
  options.book.offer({
    chat_id: options.chatId,
    proposal,
    offered_ms: options.clock.now().getTime(),
    purpose: "briefing",
    time,
  });
  return say("briefing_offer", language, {
    time,
    zone: zone.name,
    first: proposal.next[0] ?? "",
  });
}

/**
 * Keeps the briefing that the owner said yes to: the cron job is saved with the blueprint, the one that was kept before is paused, and the
 * time is kept in the morning state, where the morning message finds the briefing's messages.
 */
async function keepBriefing(
  options: ReminderOptions,
  service: CronService,
  waiting: PendingReminder,
  language: Language,
): Promise<string> {
  const { book, chatId, appHome } = options;
  const job = await service.save(waiting.proposal, saveCommandOf(chatId, waiting));
  const morning = MorningBook.open(appHome);
  const previous = morning.state.briefing;
  if (previous !== undefined && previous.job_id !== job.job_id)
    await service.pause(previous.job_id);
  morning.setBriefing({ job_id: job.job_id, time: waiting.time ?? "08:00" });
  book.takePending(chatId);
  const subscription = alertsSubscription(appHome);
  const subscribed =
    subscription !== undefined &&
    subscription.destination === canonicalId(chatId) &&
    Date.parse(subscription.until_utc) > options.clock.now().getTime();
  return say(subscribed ? "briefing_kept" : "briefing_kept_unsubscribed", language, {
    time: waiting.time ?? "",
  });
}
