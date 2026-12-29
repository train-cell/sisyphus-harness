/**
 * What the loop writes into the record (plan H1). Every message of the conversation is kept exactly and has one event that
 * names it, so a later worker can build the conversation again letter by letter (resume.ts). Text for people goes into the
 * session as an entry.
 *
 * Whatever is written here is in the record before an observer hears of it.
 */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Defect } from "../checks/arguments.ts";
import type { Follows, NewEvent, RunStore, WrittenEvent } from "../kernel/run-store.ts";
import type { Takeover } from "../retry/keys.ts";
import type { AttemptFailure } from "../retry/policy.ts";
import { withWholeLetters } from "../text.ts";
import { KeylessText } from "./keyless.ts";
import { picturesOf } from "./pictures.ts";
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
  /** Why it failed, in one line for the person. Only when the person is the one who can change it. */
  readonly why?: string;
  /** Where the whole output is, when the model got only a part. */
  readonly output?: readonly string[];
  /** Digests that say whether a later failure is the same one. */
  readonly callKey: string;
  readonly failureKey?: string;
}

/** Why an answer was taken back that nothing was wrong with on its way. */
export const STOPPED_BY_RULE = "triggered_rule";

export class Journal {
  readonly #store: RunStore;
  readonly #observe: Observer | undefined;
  /** The words of the model, as they may be kept and shown. */
  readonly #words: KeylessText;
  #pending = "";
  #writing: Promise<void> | null = null;
  #failure: { readonly error: unknown } | null = null;
  #last: Promise<void> = Promise.resolve();

  constructor(store: RunStore, observe?: Observer) {
    this.#store = store;
    this.#observe = observe;
    this.#words = new KeylessText(store);
  }

  async event(given: NewEvent): Promise<WrittenEvent> {
    // Tools, checks, the gate and the user bring words too, and one broken letter must not cost the run its receipt.
    const event = withWholeLetters(given);
    // Text that came before the event must also stand before it.
    await this.flush();
    const written = await this.#store.append(event);
    const { message: _kept, ...told } = event;
    this.#observe?.({
      kind: "event",
      seq: written.seq,
      event: { ...told, payload: { ...event.payload, ...written.names } },
    });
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
    // The other half of the last letter never came, or the rest of what could have been a key.
    if (this.#pending !== "" || this.#words.isHolding) await this.#write(true);
  }

  #write(last: boolean): Promise<void> {
    this.#writing ??= this.#writeText(last).finally(() => {
      this.#writing = null;
    });
    // The failure is thrown again by the next `flush`, which every event waits for.
    this.#writing.catch(() => undefined); // intentionally ignored: `flush` reports it
    return this.#writing;
  }

  /**
   * `user` is the goal, `steer` what a person says while the run works, `program` what the harness says itself. `delivers` is the ID of the
   * waiting message that this one is. `person` are the words of a person with which the goal of a run below another one begins.
   */
  input(
    message: Message,
    turn: number,
    role: "system" | "user" | "steer" | "program",
    {
      delivers,
      below = false,
      person,
    }: {
      readonly delivers?: string | undefined;
      readonly below?: boolean;
      readonly person?: string | undefined;
    } = {},
  ): Promise<void> {
    const whole = textOf(message);
    const isWritten = role === "user" && below;
    const isTheirs = person !== undefined && `${whole}\n\n`.startsWith(`${person}\n\n`);
    // The goal of a run below another one is written by that one, and by no person. Only the words that it has from a person are theirs.
    const by = isWritten && !isTheirs ? "program" : role;
    const text = isWritten && isTheirs ? person : whole;
    return this.#inOrder(async () => {
      const entry = by === "system" ? {} : { entry: { role: by, turn, text } };
      await this.event({
        type: "status",
        payload: { phase: "input", turn, role, ...shows(message) },
        message: {
          content: JSON.stringify(message),
          ...entry,
          ...(delivers === undefined ? {} : { delivers }),
        },
      });
    });
  }

  /** The conversation is these messages from here on, whatever it was before. */
  context(messages: readonly Message[], turn: number, follows?: Follows): Promise<void> {
    return this.#inOrder(async () => {
      await this.event({
        type: "status",
        payload: { phase: "context", turn, messages: messages.length },
        message: { content: JSON.stringify(messages) },
        ...(follows === undefined ? {} : { follows }),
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
      const { names } = await this.event({
        type: "status",
        payload: {
          phase: "answer",
          turn,
          calls: message.content.filter((part) => part.type === "toolCall").length,
          use,
          ...(refused === null ? {} : { refused: refused.code }),
        },
        message: {
          content: JSON.stringify(message),
          entry: { role: "assistant", turn, text: textOf(message) },
        },
      });
      return names.message ?? [];
    });
  }

  async retry(
    turn: number,
    failure: AttemptFailure,
    waitMs: number,
    use: AttemptUse,
    {
      untilMs,
      picturesLeft,
      takeover,
    }: {
      /** The end of a limit of the provider that the run waits for. */
      readonly untilMs?: number | undefined;
      /** How many pictures have left the conversation, because the request was too large. */
      readonly picturesLeft?: number | undefined;
      /** Another key of the provider goes on, by its name. */
      readonly takeover?: Takeover | undefined;
    } = {},
  ): Promise<void> {
    await this.event({
      type: "status",
      payload: {
        phase: "retry",
        turn,
        reason: failure.reason,
        ...(failure.status === null ? {} : { status: failure.status }),
        wait_ms: waitMs,
        ...(untilMs === undefined ? {} : { until: new Date(untilMs).toISOString() }),
        ...(picturesLeft === undefined ? {} : { pictures_left: picturesLeft }),
        ...(takeover === undefined ? {} : takenOver(takeover)),
        // Whoever shows the text of this turn takes it away: the next attempt says everything again.
        drop_text: true,
        use,
      },
    });
  }

  /**
   * The provider, or a rule of ours, has refused for the last time, and the run ends because of it. `said`: the words of the refusal, or null.
   * Without words and without a number the receipt says it all.
   */
  async refused(
    turn: number,
    { reason, status }: AttemptFailure,
    said: string | null,
    /** The one of several keys that the provider does not take, or that was not sent. */
    key?: string,
  ): Promise<void> {
    if (said === null && (status === null || status < 400)) return;
    await this.event({
      type: "status",
      payload: {
        ...{ phase: "refused", turn, reason },
        ...(status === null ? {} : { status }),
        ...(said === null ? {} : { said }),
        ...(key === undefined ? {} : { key }),
      },
    });
  }

  /** An answer that somebody who reads along has ended. For whoever shows it, it is a repeat like any other. */
  async stopped(turn: number, rule: string, use: AttemptUse): Promise<void> {
    await this.event({
      type: "status",
      payload: {
        phase: "retry",
        turn,
        reason: STOPPED_BY_RULE,
        rule,
        wait_ms: 0,
        drop_text: true,
        use,
      },
    });
  }

  result(message: ToolResultMessage, note: ToolResultNote): Promise<void> {
    return this.#inOrder(async () => {
      await this.event({
        type: "tool_result",
        payload: {
          turn: note.turn,
          call: note.index,
          call_id: message.toolCallId,
          tool: message.toolName,
          ok: note.ok,
          ...(note.code === undefined ? {} : { code: note.code }),
          ...(note.why === undefined ? {} : { why: note.why }),
          ...(note.output === undefined ? {} : { output: note.output }),
          ...shows(message),
          call_key: note.callKey,
          ...(note.failureKey === undefined ? {} : { failure_key: note.failureKey }),
        },
        message: {
          content: JSON.stringify(message),
          entry: { role: "tool", turn: note.turn, text: textOf(message) },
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
      if (text === "" && !(last && this.#words.isHolding)) return;
      let seen: string;
      try {
        seen = await this.#words.next(text, last);
        if (seen === "") continue;
        await this.#store.text(seen);
      } catch (error) {
        this.#failure ??= { error };
        throw error;
      }
      this.#observe?.({ kind: "text", text: seen });
    }
  }
}

/** So a surface knows without reading each message which one has a picture to show. The message names it. */
const shows = (message: Message): { readonly pictures?: number } => {
  const { length } = picturesOf(message);
  return length === 0 ? {} : { pictures: length };
};

/** Ends with the first half of a surrogate pair. */
const HALF_LETTER = /[\ud800-\udbff]$/;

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

const takenOver = ({ key, instead_of, untilMs }: Takeover) => ({
  ...{ key, instead_of },
  ...(untilMs === null ? {} : { rests_until: new Date(untilMs).toISOString() }),
});
