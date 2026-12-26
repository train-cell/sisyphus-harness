/**
 * The morning of the owner on WhatsApp (plan §13 functions 3 and 5, H15; R3, R40): one message a day that carries the alerts the quiet hours
 * held, the digest of the changes the gate decided alone, and the assistant's briefing when the owner asked for one. This file holds the
 * clock of the morning and the state of its messages. The state is a file of its own in the plugin folder.
 *
 * `sending` is written before a message goes into the outbox, and it is cleared only after the rows that the message replaces are closed. A kill
 * in between finds the same message with the same key and the same rows, so the owner gets it once.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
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

/** The state file of the morning. A file that does not read is kept beside under another name, and the state starts empty. */
export class MorningBook {
  readonly #file: string;
  #state: MorningState;

  /** The name of the damaged file that was kept beside, when there was one. */
  readonly damaged: string | undefined;

  private constructor(file: string, state: MorningState, damaged: string | undefined) {
    this.#file = file;
    this.#state = state;
    this.damaged = damaged;
  }

  static open(appHome: string): MorningBook {
    const file = inside(appHome, "morning.json");
    if (!existsSync(file)) return new MorningBook(file, {}, undefined);
    const state = stateOf(readFileSync(file, "utf8"));
    if (state !== undefined) return new MorningBook(file, state, undefined);
    const aside = `${file}.damaged-${Date.now()}`;
    renameSync(file, aside);
    return new MorningBook(file, {}, basename(aside));
  }

  get state(): MorningState {
    return this.#state;
  }

  /** Writes the state as a whole. The file is replaced in one step, so a kill leaves the old one or the new one. */
  write(next: MorningState): void {
    this.#state = next;
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, this.#file);
  }

  /** Sets the kept briefing, or clears it when the owner switched it off. */
  setBriefing(briefing: MorningState["briefing"]): void {
    this.write({ ...this.#state, briefing });
  }

  /** The owner's last words are in this language: the digest is said in it. Nothing is written when it is the same. */
  noteLanguage(language: Exclude<Language, "both">): void {
    if (this.#state.language === language) return;
    this.write({ ...this.#state, language });
  }
}

/** The state of a file's text, or undefined when the text is not one: a half line, or a list in place of the object. */
function stateOf(text: string): MorningState | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // intentionally fixed: a text that is no JSON has no state; the caller keeps that file beside and starts again.
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  return parsed as MorningState;
}
