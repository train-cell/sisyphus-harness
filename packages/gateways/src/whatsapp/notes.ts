/**
 * The voice notes of the library mode (plan §13 function 2). The library brings the address of a sound and its key once, with the message, and
 * the sound is loaded when the note has its turn, perhaps after a restart. So both are kept in a file of the plugin, for the owner alone, and
 * for a day at most. The sound itself is never in it.
 */
import type { Clock } from "@harness/cron";
import { GatewayError } from "../core/errors.ts";
import { isObject, KeptFile } from "./kept.ts";
import type { LibraryMessage } from "./library-socket.ts";

const DAY_MS = 86_400_000;
/** The oldest goes first when there are more. */
const MOST_NOTES = 500;
/** An address of WhatsApp is far shorter, and a key has 32 bytes. The sender writes both, and the file has a most size for all notes. */
const MOST_ADDRESS = 4_096;
const MOST_KEY_BYTES = 64;

interface Note {
  readonly id: string;
  readonly at_ms: number;
  readonly url: string;
  readonly path: string;
  readonly key: string;
}

const isNote = (value: unknown): boolean =>
  isObject(value) &&
  typeof value.at_ms === "number" &&
  [value.id, value.url, value.path, value.key].every((text) => typeof text === "string");

const notesOf = (value: unknown): readonly Note[] | undefined =>
  Array.isArray(value) && value.every(isNote) ? (value as readonly Note[]) : undefined;

export class NoteBook {
  readonly #kept: KeptFile<readonly Note[]>;
  readonly #clock: Pick<Clock, "now">;

  constructor(file: string, clock: Pick<Clock, "now">) {
    this.#kept = new KeptFile<readonly Note[]>(file, notesOf, []);
    this.#clock = clock;
  }

  /** Keeps what loads the sound of this message. A message that is no voice note, or whose address is too long, is left out. */
  keep(id: string, audio: unknown): void {
    if (!isObject(audio) || audio.ptt !== true || !(audio.mediaKey instanceof Uint8Array)) return;
    const now = this.#clock.now().getTime();
    const url = String(audio.url ?? "");
    const path = String(audio.directPath ?? "");
    if (Math.max(url.length, path.length) > MOST_ADDRESS || audio.mediaKey.length > MOST_KEY_BYTES)
      return;
    const note: Note = {
      id,
      at_ms: now,
      url,
      path,
      key: Buffer.from(audio.mediaKey).toString("base64"),
    };
    this.#kept.change((notes) =>
      [...notes.filter((one) => one.id !== id && now - one.at_ms < DAY_MS), note].slice(
        -MOST_NOTES,
      ),
    );
  }

  /** The message as the library loads its sound (lib/Utils/messages.js:1075). */
  messageOf(id: string): LibraryMessage {
    const note = this.#kept.read().find((one) => one.id === id);
    if (note === undefined)
      throw new GatewayError("ERR_NOTE_UNKNOWN", "nothing is kept that loads this voice note");
    const { url, path, key } = note;
    const audioMessage = {
      ptt: true,
      url,
      directPath: path === "" ? undefined : path,
      mediaKey: Buffer.from(key, "base64"),
    };
    return { key: { id }, message: { audioMessage } };
  }
}

/** The bytes of a stream, up to `most`: a sender decides how long a sound is. */
export async function bytesOf(
  stream: AsyncIterable<Uint8Array> & { destroy(error?: Error): unknown },
  most: number,
): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    // The library checks at the end that the sound is the one that was sent, so nothing of it is used before.
    for await (const piece of stream) {
      size += piece.byteLength;
      if (size > most)
        throw new GatewayError("ERR_VOICE_LONG", `the sound is longer than ${most} bytes`);
      pieces.push(piece);
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(pieces);
}
