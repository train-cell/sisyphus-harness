/**
 * What each chat has chosen with `/voice`, and which messages came as a voice note (plan §13 function 2, H15). Both decide how an answer goes
 * out, and an answer can go out after a restart, so both are kept in a file. A real account brings each message once: a choice that lived in
 * the memory of the process only would be forgotten.
 */
import { type VoiceMode, VoiceModes } from "@harness/voice";
import { isObject, readKept, writeKept } from "./kept.ts";
import { inside } from "./paths.ts";

/** How many voice notes are remembered: the oldest goes first. Their answers are out long before that. */
const HEARD_KEPT = 1_000;

interface Book {
  readonly modes: Readonly<Record<string, VoiceMode>>;
  readonly heard: readonly string[];
}

const isMode = (value: unknown): value is VoiceMode =>
  value === "auto" || value === "text" || value === "audio";

function bookOf(value: unknown): Book | undefined {
  if (!isObject(value) || !isObject(value.modes) || !Array.isArray(value.heard)) return undefined;
  const modes = Object.fromEntries(
    Object.entries(value.modes).filter((entry): entry is [string, VoiceMode] => isMode(entry[1])),
  );
  return { modes, heard: value.heard.filter((id): id is string => typeof id === "string") };
}

export class VoiceBook {
  readonly #file: string;
  readonly #modes = new VoiceModes();
  #book: Book;

  private constructor(file: string, book: Book) {
    this.#file = file;
    this.#book = book;
    for (const [chat, mode] of Object.entries(book.modes))
      this.#modes.command(chat, `/voice ${mode}`);
  }

  /** The book of an app home. A damaged file is put beside: each chat is then in `auto` again, and its answers come as text. */
  static open(appHome: string): VoiceBook {
    const file = inside(appHome, "voice.json");
    return new VoiceBook(file, readKept(file, bookOf).value ?? { modes: {}, heard: [] });
  }

  of(chat: string): VoiceMode {
    return this.#modes.of(chat);
  }

  /** Reads a `/voice` command and keeps the choice. Null when the text is another one, else the answer in both languages. */
  command(chat: string, text: string): ReturnType<VoiceModes["command"]> {
    const before = this.#modes.of(chat);
    const reply = this.#modes.command(chat, text);
    const now = this.#modes.of(chat);
    if (now !== before) this.#write({ ...this.#book, modes: { ...this.#book.modes, [chat]: now } });
    return reply;
  }

  /** The message came as a voice note: with `auto`, its answer is spoken too. */
  noteHeard(messageId: string): void {
    if (this.wasHeard(messageId)) return;
    this.#write({ ...this.#book, heard: [...this.#book.heard, messageId].slice(-HEARD_KEPT) });
  }

  wasHeard(messageId: string): boolean {
    return this.#book.heard.includes(messageId);
  }

  #write(next: Book): void {
    writeKept(this.#file, next);
    this.#book = next;
  }
}
