/**
 * The recorded events of the last hours, below `$APP_HOME/recordings`. Only their owner can read them. They are removed when
 * the person has decided about the draft, and 24 hours after their beginning at the latest (plan §9.2): a timer does it while
 * a program runs, and the next start does it when none ran. After that time nobody can read them either.
 */
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { type Clock, systemClock } from "../clock.ts";
import { RuntimeError } from "../errors.ts";
import {
  headerOf,
  isRecordingId,
  MAX_BYTES,
  MAX_EVENTS,
  type RecordedEvent,
  type Recording,
  type RecordingHeader,
  readRecording,
  tooLong,
} from "./events.ts";

export const KEPT_MS = 24 * 60 * 60 * 1_000;
/** A beginning that lies further in the future than this was written with a wrong clock, so nobody knows its age. */
const WRONG_CLOCK_MS = 60 * 60 * 1_000;
/** Timers stand still while the computer sleeps, so none of them waits for a whole day. */
const LOOK_MS = 5 * 60 * 1_000;
const ENDING = ".jsonl";

export interface RecordingsOptions {
  readonly clock?: Clock;
  /** Hears what could not be removed in time. Nobody else would tell the person. */
  readonly onProblem: (error: unknown) => void;
}

/** A recording that is being written. Each event is in the file as soon as `add` is done. */
export interface OpenRecording {
  add(event: RecordedEvent): Promise<void>;
  close(): Promise<void>;
}

export class Recordings {
  readonly #folder: string;
  readonly #clock: Clock;
  readonly #onProblem: (error: unknown) => void;
  readonly #timers = new Set<() => void>();
  #sweeping: Promise<void> = Promise.resolve();

  private constructor(appHome: string, { clock = systemClock, onProblem }: RecordingsOptions) {
    this.#folder = join(appHome, "recordings");
    this.#clock = clock;
    this.#onProblem = onProblem;
  }

  /** Removes what is too old before anything else, and goes on doing it until `close`. */
  static async open(appHome: string, options: RecordingsOptions): Promise<Recordings> {
    const made = new Recordings(appHome, options);
    await mkdir(made.#folder, { recursive: true, mode: 0o700 });
    await made.sweep();
    for (const id of await made.#ids()) {
      try {
        made.#removeAt(await made.#endOf(id));
      } catch (error) {
        made.#onProblem(error);
      }
    }
    return made;
  }

  /** Stops the timers. The recordings stay until the next start. */
  close(): void {
    for (const cancel of this.#timers) cancel();
    this.#timers.clear();
  }

  async begin(header: RecordingHeader): Promise<OpenRecording> {
    const file = await open(this.#placeOf(header.recording_id), "wx", 0o600);
    this.#removeAt(Date.parse(header.started_at) + KEPT_MS);
    return writing(file, header);
  }

  async read(id: string): Promise<Recording> {
    const text = await this.#textOf(this.#placeOf(id));
    if (text === null) throw gone();
    const recording = readRecording(text);
    if (this.#isOver(Date.parse(recording.header.started_at) + KEPT_MS)) {
      await this.remove(id);
      throw gone();
    }
    return recording;
  }

  /** Removes the events. To do it twice is no error, so an interrupted decision can be made again. */
  async remove(id: string): Promise<void> {
    await unlinked(this.#placeOf(id));
  }

  /** Removes everything that has had its 24 hours. */
  async sweep(): Promise<void> {
    for (const id of await this.#ids()) {
      try {
        if (this.#isOver(await this.#endOf(id))) await this.remove(id);
      } catch (error) {
        // One that cannot be removed keeps no other one alive.
        this.#onProblem(error);
      }
    }
  }

  /** Waits for the removals that a timer has begun. */
  async settled(): Promise<void> {
    await this.#sweeping;
  }

  async #ids(): Promise<string[]> {
    const names = await readdir(this.#folder);
    const ids = names.filter((name) => name.endsWith(ENDING)).map((name) => name.slice(0, -6));
    return ids.filter(isRecordingId);
  }

  #isOver(end: number): boolean {
    const now = this.#clock.now();
    return end <= now || end - KEPT_MS > now + WRONG_CLOCK_MS;
  }

  #removeAt(time: number): void {
    const cancel = this.#clock.after(Math.min(time - this.#clock.now(), LOOK_MS), () => {
      this.#timers.delete(cancel);
      if (!this.#isOver(time)) return this.#removeAt(time);
      this.#sweeping = this.#sweeping.then(() => this.sweep()).catch(this.#onProblem);
    });
    this.#timers.add(cancel);
  }

  /** When its day is over. A file whose first line is broken goes by the time of its last change. */
  async #endOf(id: string): Promise<number> {
    const place = this.#placeOf(id);
    const text = await this.#textOf(place).catch(() => null); // intentionally ignored: then its time of change counts
    const header = headerOf(text?.split("\n", 1)[0]);
    if (header !== null) return Date.parse(header.started_at) + KEPT_MS;
    const { mtimeMs } = await lstat(place);
    return Math.ceil(mtimeMs) + KEPT_MS;
  }

  /** Null when there is no such file. A link is none. */
  async #textOf(place: string): Promise<string | null> {
    let file: FileHandle;
    try {
      file = await open(place, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (["ENOENT", "ELOOP"].includes(systemCode(error))) return null;
      throw error;
    }
    try {
      const { size } = await file.stat();
      if (size > MAX_BYTES) throw tooLong();
      return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  }

  #placeOf(id: string): string {
    if (!isRecordingId(id)) throw gone();
    return join(this.#folder, `${id}${ENDING}`);
  }
}

function writing(file: FileHandle, header: RecordingHeader): OpenRecording {
  let bytes = 0;
  let count = 0;
  const write = async (value: RecordingHeader | RecordedEvent) => {
    const line = Buffer.from(`${JSON.stringify(value)}\n`);
    bytes += line.length;
    if (bytes > MAX_BYTES) throw tooLong();
    await file.appendFile(line);
  };
  let first: Promise<void> | null = write(header);
  return {
    async add(event) {
      if (++count > MAX_EVENTS) throw tooLong();
      await first;
      first = null;
      await write(event);
    },
    async close() {
      await first;
      await file.close();
    },
  };
}

async function unlinked(place: string): Promise<void> {
  try {
    await unlink(place);
  } catch (error) {
    if (systemCode(error) !== "ENOENT") throw error;
  }
}

const systemCode = (error: unknown): string =>
  String((error as { code?: unknown } | null)?.code ?? "");
const gone = () => new RuntimeError("ERR_RECORD_GONE", "there is no such recording any more");
