/**
 * What the loop writes into the record (plan H1). Every message of the conversation is kept exactly and has one event that
 * names it, so a later worker can build the conversation again letter by letter (resume.ts). Text for people goes into the
 * session as an entry.
 *
 * Whatever is written here is in the record before an observer hears of it.
 */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Defect } from "../checks/arguments.ts";
import type { NewEvent, RunStore, WrittenEvent } from "../kernel/run-store.ts";
import type { AttemptFailure } from "../retry/policy.ts";
import type { AttemptUse } from "./spend.ts";

/** Hears of each thing after it is in the record. */
export type Observer = (
  written:
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "event"; readonly seq: number; readonly event: NewEvent },
) => void;

export interface ToolResultNote {
  readonly turn: number;
  /** The place of the call in its answer. */
  readonly index: number;
  readonly ok: boolean;
  readonly code?: string;
  /** Where the whole output is, when the model got only a part. */
  readonly output?: readonly string[];
  /** Digests that say whether a later failure is the same one. */
  readonly callKey: string;
  readonly failureKey?: string;
}

export class Journal {
  readonly #store: RunStore;
  readonly #observe: Observer | undefined;
  #pending = "";
  #writing: Promise<void> | null = null;
  #failure: { readonly error: unknown } | null = null;
  #last: Promise<void> = Promise.resolve();

  constructor(store: RunStore, observe?: Observer) {
    this.#store = store;
    this.#observe = observe;
  }

  async event(event: NewEvent): Promise<WrittenEvent> {
    // Text that came before the event must also stand before it.
    await this.flush();
    const written = await this.#store.append(event);
    this.#observe?.({ kind: "event", seq: written.seq, event });
    return written;
  }

  /** Takes text without waiting. While one write is on its way, more text gathers and goes with the next. */
  text(text: string): void {
    this.#pending += text;
    this.#write(false);
  }

  async flush(): Promise<void> {
    if (this.#failure !== null) throw this.#failure.error;
    while (this.#writing !== null) await this.#writing;
    // The other half of the last letter never came.
    if (this.#pending !== "") await this.#write(true);
  }

  #write(last: boolean): Promise<void> {
    this.#writing ??= this.#writeText(last).finally(() => {
      this.#writing = null;
    });
    // The failure is thrown again by the next `flush`, which every event waits for.
    this.#writing.catch(() => undefined); // intentionally ignored: `flush` reports it
    return this.#writing;
  }

  input(message: Message, turn: number, role: "system" | "user" | "steer"): Promise<void> {
    return this.#inOrder(async () => {
      const text = textOf(message);
      const kept = await this.#store.keep(JSON.stringify(message));
      const entry = role === "system" ? undefined : await this.#store.entry({ role, turn, text });
      await this.event({
        type: "status",
        payload: { phase: "input", turn, role, message: kept, ...entryOf(entry) },
      });
    });
  }

  answer(
    message: AssistantMessage,
    turn: number,
    use: AttemptUse,
    refused: Defect | null,
  ): Promise<readonly string[]> {
    return this.#inOrder(async () => {
      const kept = await this.#store.keep(JSON.stringify(message));
      const entry = await this.#store.entry({ role: "assistant", turn, text: textOf(message) });
      await this.event({
        type: "status",
        payload: {
          phase: "answer",
          turn,
          message: kept,
          ...entryOf(entry),
          calls: message.content.filter((part) => part.type === "toolCall").length,
          use,
          ...(refused === null ? {} : { refused: refused.code }),
        },
      });
      return kept;
    });
  }

  async retry(
    turn: number,
    failure: AttemptFailure,
    waitMs: number,
    use: AttemptUse,
  ): Promise<void> {
    await this.event({
      type: "status",
      payload: {
        phase: "retry",
        turn,
        reason: failure.reason,
        ...(failure.status === null ? {} : { status: failure.status }),
        wait_ms: waitMs,
        // Whoever shows the text of this turn takes it away: the next attempt says everything again.
        drop_text: true,
        use,
      },
    });
  }

  result(message: ToolResultMessage, note: ToolResultNote): Promise<void> {
    return this.#inOrder(async () => {
      const kept = await this.#store.keep(JSON.stringify(message));
      const entry = await this.#store.entry({
        role: "tool",
        turn: note.turn,
        text: textOf(message),
      });
      await this.event({
        type: "tool_result",
        payload: {
          turn: note.turn,
          call: note.index,
          call_id: message.toolCallId,
          tool: message.toolName,
          ok: note.ok,
          ...(note.code === undefined ? {} : { code: note.code }),
          message: kept,
          ...entryOf(entry),
          ...(note.output === undefined ? {} : { output: note.output }),
          call_key: note.callKey,
          ...(note.failureKey === undefined ? {} : { failure_key: note.failureKey }),
        },
      });
    });
  }

  /** One message after the other: each entry of the session names the one before it. */
  #inOrder<T>(write: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(write);
    this.#last = mine.then(
      () => undefined,
      () => undefined,
    ); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  /** A letter may come in two halves, in two pieces. The first half waits for the second one, unless this is the last. */
  async #writeText(last: boolean): Promise<void> {
    for (;;) {
      const open = !last && HALF_LETTER.test(this.#pending) ? this.#pending.slice(-1) : "";
      const text = this.#pending.slice(0, this.#pending.length - open.length).toWellFormed();
      this.#pending = open;
      if (text === "") return;
      try {
        await this.#store.text(text);
      } catch (error) {
        this.#failure ??= { error };
        throw error;
      }
      this.#observe?.({ kind: "text", text });
    }
  }
}

/** Ends with the first half of a surrogate pair. */
const HALF_LETTER = /[\ud800-\udbff]$/;

const entryOf = (entry: string | undefined) => (entry === undefined ? {} : { entry_id: entry });

/** Only what the model said. */
export function saidIn(message: AssistantMessage): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/** A message as text, for people and for the search. */
export function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "toolCall") return `[${part.name}] ${JSON.stringify(part.arguments)}`;
      return "";
    })
    .filter((text) => text !== "")
    .join("\n");
}
