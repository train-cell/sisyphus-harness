/**
 * Reads the raw events of each dialect, beside the vendor adapter. The vendor adapter is made to be forgiving: it repairs
 * argument text, joins pieces by position and reads a missing number as zero. The strict checks need what was really
 * sent, so these readers keep the argument text as it came and know the end signal of their own dialect (plan H4).
 */
import type { WireCall, WireReport } from "./types.ts";
import { anthropicCounts, type Counts, openaiCounts } from "./usage.ts";

export type Fields = Readonly<Record<string, unknown>>;

export function fields(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Arguments are text. A server that sends them as JSON instead still said something, and it must not be lost. */
export function argumentText(value: unknown): string {
  return value === undefined || value === null || typeof value === "string"
    ? text(value)
    : JSON.stringify(value);
}

export interface OpenCall {
  id: string;
  name: string;
  args: string;
  closed: boolean;
  mixed: boolean;
  signature?: string;
}

export interface WireReader {
  /** Takes one raw event. */
  read(event: unknown): void;
  report(tooLarge: boolean): WireReport;
}

export function calls(open: Iterable<OpenCall>, whole: (call: OpenCall) => boolean): WireCall[] {
  return [...open].map((call) => ({
    // They go into the record and back to the provider, and neither takes a broken letter.
    id: call.id.toWellFormed(),
    name: call.name.toWellFormed(),
    args: call.args,
    complete: whole(call),
    mixed: call.mixed,
    ...(call.signature === undefined ? {} : { signature: call.signature.toWellFormed() }),
  }));
}

/** The arguments of a call are one JSON object, so a text that is one already is not the beginning of another. Null: it is none. */
function wholeObject(args: string): Fields | null {
  if (!args.trimEnd().endsWith("}")) return null;
  try {
    return fields(JSON.parse(args));
  } catch {
    // intentionally ignored: a text that is no JSON is no whole object, and that is the question
    return null;
  }
}

/** Google signs a call beside it: `extra_content.google.thought_signature`. */
function signatureOf(piece: Fields): string | undefined {
  const signature = text(fields(fields(piece.extra_content)?.google)?.thought_signature);
  return signature === "" ? undefined : signature;
}

/**
 * OpenAI chat completions, also as local servers send them. The end signal is a `finish_reason`. It covers all calls at
 * once: there is no signal for a single call. Some servers say `stop` where others say `tool_calls`.
 */
export class OpenAiWire implements WireReader {
  static readonly signal = "finish_reason of the choice";
  /** The call that a place stands for now. */
  readonly #open = new Map<number | string, OpenCall>();
  readonly #calls: OpenCall[] = [];
  /** Calls that began at a position after a whole one. */
  readonly #next = new Set<OpenCall>();
  #last: number | string = "";
  #finish: string | null = null;
  #usage: Counts | null = null;

  read(event: unknown): void {
    const chunk = fields(event);
    if (chunk === null) return;
    const choice = Array.isArray(chunk.choices) ? fields(chunk.choices[0]) : null;
    this.#usage = openaiCounts(chunk.usage ?? choice?.usage) ?? this.#usage;
    if (choice === null) return;
    const pieces = fields(choice.delta)?.tool_calls;
    if (Array.isArray(pieces)) for (const piece of pieces) this.#piece(fields(piece));
    if (typeof choice.finish_reason === "string") this.#finish = choice.finish_reason;
  }

  #piece(piece: Fields | null): void {
    if (piece === null) return;
    const id = text(piece.id);
    const called = fields(piece.function);
    // Without a position the ID says which call it is, and without both it is the rest of the one before.
    const place = typeof piece.index === "number" ? piece.index : id || this.#last;
    this.#last = place;
    const name = text(called?.name);
    const before = this.#open.get(place);
    let call = before;
    if (call === undefined || this.#isNext(call, id, name)) {
      call = { id: "", name: "", args: "", closed: false, mixed: false };
      if (before !== undefined) this.#next.add(call);
      this.#open.set(place, call);
      this.#calls.push(call);
    }
    // A second ID or name at the same position, or a piece after the end, belongs to another call.
    if (id !== "" && call.id !== "" && id !== call.id) call.mixed = true;
    if (name !== "" && call.name !== "" && name !== call.name) call.mixed = true;
    if (this.#finish !== null) call.mixed = true;
    call.id ||= id;
    call.name ||= name;
    call.args += argumentText(called?.arguments);
    const signature = signatureOf(piece);
    if (signature !== undefined) call.signature ??= signature;
  }

  /**
   * Some servers send whole calls and give each of them the position 0. Such a call begins with an ID and a name of its own after a call that
   * is whole. Everything else at a position that is taken stays a mixture that nobody can take apart. So does the same tool after `{}`: that
   * can be a place for the arguments that come now under a new ID, and then the model has not made the first call.
   */
  #isNext(before: OpenCall, id: string, name: string): boolean {
    const isOther = id !== "" && name !== "" && before.id !== "" && id !== before.id;
    if (!isOther || before.mixed || this.#finish !== null) return false;
    const args = wholeObject(before.args);
    return args !== null && (Object.keys(args).length > 0 || name !== before.name);
  }

  report(tooLarge: boolean): WireReport {
    const whole = ["tool_calls", "function_call", "stop"].includes(this.#finish ?? "");
    // Whoever sends whole calls sends the next one whole too. A rest under a new ID is no call.
    for (const call of this.#next) if (wholeObject(call.args) === null) call.mixed = true;
    return {
      calls: calls(this.#calls, () => whole),
      ended: this.#finish !== null,
      finish: this.#finish,
      cutByLength: this.#finish === "length",
      tooLarge,
      usage: this.#usage,
    };
  }
}

/**
 * Anthropic messages. The response has ended after a stop reason and the event `message_stop`. A call is whole when its own
 * block was stopped and the response ended by itself: a block that the output limit cut is stopped as well.
 */
export class AnthropicWire implements WireReader {
  static readonly signal = "content_block_stop of the call, then message_stop";
  readonly #open = new Map<number, OpenCall>();
  readonly #usage: unknown[] = [];
  #finish: string | null = null;
  #stopped = false;

  read(raw: unknown): void {
    const event = fields(raw);
    if (event === null) return;
    const index = typeof event.index === "number" ? event.index : -1;
    switch (event.type) {
      case "message_start":
        this.#usage.push(fields(event.message)?.usage);
        break;
      case "content_block_start":
        this.#start(index, fields(event.content_block));
        break;
      case "content_block_delta": {
        const delta = fields(event.delta);
        const call = this.#open.get(index);
        if (call !== undefined && delta?.type === "input_json_delta") {
          if (call.closed) call.mixed = true;
          call.args += text(delta.partial_json);
        }
        break;
      }
      case "content_block_stop": {
        const call = this.#open.get(index);
        if (call !== undefined) call.closed = true;
        break;
      }
      case "message_delta": {
        const reason = fields(event.delta)?.stop_reason;
        if (typeof reason === "string") this.#finish = reason;
        this.#usage.push(event.usage);
        break;
      }
      case "message_stop":
        this.#stopped = true;
        break;
    }
  }

  #start(index: number, block: Fields | null): void {
    if (block?.type !== "tool_use") return;
    const before = this.#open.get(index);
    if (before !== undefined) {
      before.mixed = true;
      return;
    }
    // Arguments usually follow in pieces. A server that sends them at once puts them here.
    const whole = fields(block.input);
    const args = whole !== null && Object.keys(whole).length > 0 ? JSON.stringify(whole) : "";
    this.#open.set(index, {
      id: text(block.id),
      name: text(block.name),
      args,
      closed: false,
      mixed: false,
    });
  }

  report(tooLarge: boolean): WireReport {
    const ended = this.#stopped && this.#finish !== null;
    const whole =
      this.#stopped && ["tool_use", "end_turn", "stop_sequence"].includes(this.#finish ?? "");
    return {
      calls: calls(this.#open.values(), (call) => call.closed && whole),
      ended,
      finish: this.#finish,
      cutByLength: this.#finish === "max_tokens",
      tooLarge,
      usage: anthropicCounts(this.#usage),
    };
  }
}
