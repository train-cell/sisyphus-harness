/** Where events come from. Everything after this port is the same for a file and for a real screen. */
import { readFile } from "node:fs/promises";
import type { Language, RecordedEvent } from "./events.ts";
import { type Recording, readRecording } from "./events.ts";

/** What the person says before they begin. */
export interface RecordingOrder {
  /** What they are going to show. */
  readonly title: string | null;
  /** The language of the skill. Without it the title decides. */
  readonly language?: Language;
  /** The fields whose text is another one each time. Only what is typed into these is kept. */
  readonly inputs: readonly string[];
}

export interface Recorder {
  /**
   * Gives each event as it happens. It ends after `end`, when the person has stopped it. When it ends without one, the
   * recording was cut off. Throws when it may not start.
   */
  record(order: RecordingOrder, signal: AbortSignal): AsyncIterable<RecordedEvent>;
}

/** Plays a file with recorded events. */
export class FileRecorder implements Recorder {
  readonly #recording: Recording;

  private constructor(recording: Recording) {
    this.#recording = recording;
  }

  static async open(path: string): Promise<FileRecorder> {
    return new FileRecorder(readRecording(await readFile(path, "utf8")));
  }

  /** What the person had said when the file was made. */
  get order(): RecordingOrder {
    const { title, language, inputs } = this.#recording.header;
    return { title, language, inputs };
  }

  async *record(_order: RecordingOrder, signal: AbortSignal): AsyncGenerator<RecordedEvent> {
    for (const event of this.#recording.events) {
      signal.throwIfAborted();
      yield event;
    }
  }
}
