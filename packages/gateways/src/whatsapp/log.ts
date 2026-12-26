/**
 * The log of the plugin (plan H15, R37): one line for each event that the channel notes, in a file of the plugin's folder. The file rotates
 * when the next line would take it past its size, and only so many files are kept. A line holds the time, what happened and its code. The
 * detail of an event can hold the words of a person, so it is never written.
 */
import { appendFileSync, existsSync, lstatSync, renameSync, rmSync } from "node:fs";
import type { Clock } from "@harness/cron";
import type { GatewayEvent } from "../core/gateway.ts";
import { ensurePluginFolder, inside } from "./paths.ts";

/** The size at which the file being written rotates, in bytes. */
export const LOG_LIMIT_BYTES = 16 * 1024;
/** How many files there are at most: the one being written and the rotated ones before it. */
export const LOG_FILES = 3;
const LOG_NAME = "whatsapp.log";
const LOG_MODE = 0o600;

/** The log file of the plugin under the home of the program. */
export class PluginLog {
  readonly #file: string;

  constructor(appHome: string) {
    ensurePluginFolder(appHome);
    this.#file = inside(appHome, LOG_NAME);
  }

  /** The file that is being written. The rotated ones are `file.1` (the newest) up to `file.<LOG_FILES - 1>`. */
  get file(): string {
    return this.#file;
  }

  write(line: string): void {
    const text = `${line}\n`;
    const there = lstatSync(this.#file, { throwIfNoEntry: false });
    // A pipe that nobody reads would hold the whole program at this line, and a link would lead out of the folder.
    if (there !== undefined && !there.isFile())
      throw new Error("ERR_LOG_FILE: the log of the plugin is not a file");
    if (there !== undefined && there.size + Buffer.byteLength(text) > LOG_LIMIT_BYTES)
      this.#rotate();
    appendFileSync(this.#file, text, { mode: LOG_MODE });
  }

  #rotate(): void {
    const oldest = `${this.#file}.${LOG_FILES - 1}`;
    if (existsSync(oldest)) rmSync(oldest);
    for (let n = LOG_FILES - 2; n >= 1; n -= 1) {
      const from = `${this.#file}.${n}`;
      if (existsSync(from)) renameSync(from, `${this.#file}.${n + 1}`);
    }
    renameSync(this.#file, `${this.#file}.1`);
  }
}

/**
 * The note of the channel as a line of the log: the time, what happened and its code. The detail is left out. A log that cannot be written
 * stops nothing: the channel notes in the middle of its work, also about a disk that is full.
 */
export function loggedNote(log: PluginLog, clock: Clock): (event: GatewayEvent) => void {
  return (event) => {
    try {
      log.write(`${clock.now().toISOString()} ${event.what} ${event.code}`);
    } catch {
      // intentionally ignored: the terminal of the gateway has the same event, and an answer is worth more than its line.
    }
  };
}

/**
 * Whether others than the owner decide how often such an event comes: a stranger who writes, or a state that lasts, which is met again at
 * each look. The alerts are the owner's own: each of them is told.
 */
const isDecidedByOthers = ({ what, code }: GatewayEvent): boolean =>
  what === "loop_failed" ||
  (what === "message_unreadable" && code !== "ERR_ALERT_SHAPE") ||
  // The reasons of the core for a sender or a chat are words, and everything else has an `ERR_` code.
  (what === "message_refused" && !code.startsWith("ERR_"));

/**
 * Passes the events on. Of what others decide, only the 1st, 2nd, 4th, 8th … of one reason and one day is passed on, as the core counts its
 * refusals: else anybody could push the owner's own lines out of the log.
 */
export function seldomNoted(
  clock: Clock,
  note: (event: GatewayEvent) => void,
): (event: GatewayEvent) => void {
  const counts = new Map<string, number>();
  let today = "";
  return (event) => {
    if (!isDecidedByOthers(event)) return note(event);
    const day = clock.now().toISOString().slice(0, 10);
    if (day !== today) counts.clear();
    today = day;
    const reason = `${event.what} ${event.code}`;
    const count = (counts.get(reason) ?? 0) + 1;
    counts.set(reason, count);
    if (Number.isInteger(Math.log2(count))) note(event);
  };
}
