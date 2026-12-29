/**
 * The morning of the owner on WhatsApp (plan §13 functions 3 and 5, H15; R3, R40): one message a day that carries the alerts the quiet hours
 * held, the digest of the changes the gate decided alone, and the assistant's briefing when the owner asked for one. This file holds the
 * clock of the morning and the state of its messages. The state is a file of its own in the plugin folder.
 *
 * `sending` is written before a message goes into the outbox, and it is cleared only after the rows that the message replaces are closed. A kill
 * in between finds the same message with the same key and the same rows, so the owner gets it once.
 */
import { isObject, KeptFile } from "./kept.ts";
import { inside } from "./paths.ts";
import type { Language } from "./words.ts";

/** The morning comes at this time of day, in the owner's zone: the end of the quiet hours of reminders. */
export const MORNING_LOCAL = "07:00";

/** A message that was written and whose rows are not closed yet. */
export interface Sending {
  /** The day of the morning that it belongs to, as `YYYY-MM-DD` in the owner's zone. */
  readonly day: string;
  /** The reply's own key in the outbox. The same key with the same parts is the same message. */
  readonly key: string;
  readonly chat_id: string;
  /** The parts as they go into the outbox, each with its own marker. */
  readonly parts: readonly string[];
  /** The outbox rows that this message replaces. They are closed after the message is written. */
  readonly rows: readonly string[];
  /** Whether the message carries the digest: then the digest window ends here, and the day is done. */
  readonly digest: boolean;
  readonly window_until_ms: number;
  /** The briefing alone, without an alert. Its owner has asked for it in this chat, so no subscription has to stand behind it. */
  readonly is_asked_for?: boolean;
}

export interface MorningState {
  /** The day whose morning carried its digest (or had nothing to carry). */
  readonly done_day?: string;
  /** The end of the last digest window in milliseconds. A change after it is in the next digest. */
  readonly window_from_ms?: number;
  /** The language of the owner's last words. The digest is said in it. */
  readonly language?: Exclude<Language, "both">;
  readonly sending?: Sending | undefined;
  /** The daily briefing that the owner kept: its cron job and its time (HH:MM). Its job is the clock of the morning message. */
  readonly briefing?: { readonly job_id: string; readonly time: string } | undefined;
  /** When the channel first saw that the kept briefing of the day is over its time and not there. */
  readonly missing_from_ms?: number;
}

/** The parts of a date and time in a zone, as the zone counts them. */
function partsIn(ms: number, zone: string): Record<string, string> {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return Object.fromEntries(
    formatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]),
  );
}

/** The day, `YYYY-MM-DD`, that a moment is in the zone. */
export function localDayOf(ms: number, zone: string): string {
  const parts = partsIn(ms, zone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The day and the time, `YYYY-MM-DD HH:MM`, that a moment is by the owner's clock. */
export function localTimeOf(ms: number, zone: string): string {
  const parts = partsIn(ms, zone);
  return `${localDayOf(ms, zone)} ${parts.hour}:${parts.minute}`;
}

/** The moment of a time of a day in the zone, in milliseconds. The zone's offset is found by looking at the zone's own clock. */
export function morningAt(day: string, zone: string, local = MORNING_LOCAL): number {
  const wanted = Date.parse(`${day}T${local}:00Z`);
  let at = wanted;
  for (let round = 0; round < 2; round += 1) {
    const parts = partsIn(at, zone);
    const shown = Date.parse(
      `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`,
    );
    at += wanted - shown;
  }
  return at;
}

/** The day before a day, in the zone. */
export function dayBefore(day: string, zone: string): string {
  return localDayOf(morningAt(day, zone) - 12 * 3_600_000, zone);
}

/** The state of a file. One with something else in it is damaged as a whole. */
function stateOf(value: unknown): MorningState | undefined {
  if (!isObject(value)) return undefined;
  const { done_day, window_from_ms, language, sending, briefing, missing_from_ms } = value;
  const isState =
    (done_day === undefined || typeof done_day === "string") &&
    [window_from_ms, missing_from_ms].every((ms) => ms === undefined || typeof ms === "number") &&
    (language === undefined || language === "en" || language === "el") &&
    (sending === undefined || isSending(sending)) &&
    (briefing === undefined ||
      (isObject(briefing) &&
        typeof briefing.job_id === "string" &&
        typeof briefing.time === "string" &&
        /^([01]\d|2[0-3]):[0-5]\d$/u.test(briefing.time)));
  return isState ? (value as MorningState) : undefined;
}

const isSending = (value: unknown): boolean =>
  isObject(value) &&
  [value.day, value.key, value.chat_id].every((text) => typeof text === "string") &&
  [value.parts, value.rows].every(
    (list) => Array.isArray(list) && list.every((one) => typeof one === "string"),
  ) &&
  typeof value.digest === "boolean" &&
  typeof value.window_until_ms === "number";

/**
 * The state of the morning. It is read from the file for each look and each change: the pass of the alerts, a word of the owner and a briefing
 * that is kept or switched off meet here, and none of them may write back what it read before the other one. A damaged file is put beside.
 */
export class MorningBook {
  readonly #kept: KeptFile<MorningState>;

  private constructor(kept: KeptFile<MorningState>) {
    this.#kept = kept;
  }

  static open(appHome: string): MorningBook {
    return new MorningBook(new KeptFile(inside(appHome, "morning.json"), stateOf, {}));
  }

  get state(): MorningState {
    return this.#kept.read();
  }

  /** Changes these fields and leaves the others as the file has them now. */
  change(fields: Partial<MorningState>): void {
    this.#kept.change((state) => ({ ...state, ...fields }));
  }

  /** Sets the kept briefing, or clears it when the owner switched it off. */
  setBriefing(briefing: MorningState["briefing"]): void {
    this.change({ briefing });
  }

  /** The owner's last words are in this language: the digest is said in it. Nothing is written when it is the same. */
  noteLanguage(language: Exclude<Language, "both">): void {
    if (this.state.language !== language) this.change({ language });
  }
}
