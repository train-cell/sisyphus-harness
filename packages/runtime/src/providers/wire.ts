/**
 * Reads the raw events of each dialect, beside the vendor adapter. The vendor adapter is made to be forgiving: it repairs
 * argument text, joins pieces by position and reads a missing number as zero. The strict checks need what was really
 * sent, so these readers keep the argument text as it came and know the end signal of their own dialect (plan H4).
 */
import type { WireCall, WireReport } from "./types.ts";
import { anthropicCounts, type Counts, openaiCounts } from "./usage.ts";

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Arguments are text. A server that sends them as JSON instead still said something, and it must not be lost. */
function argumentText(value: unknown): string {
  return value === undefined || value === null || typeof value === "string"
    ? text(value)
    : JSON.stringify(value);
}

interface OpenCall {
  id: string;
  name: string;
  args: string;
  closed: boolean;
  mixed: boolean;
}

export interface WireReader {
  /** Takes one raw event. */
  read(event: unknown): void;
  report(tooLarge: boolean): WireReport;
}

function calls(open: Iterable<OpenCall>, whole: (call: OpenCall) => boolean): WireCall[] {
  return [...open].map((call) => ({
    // They go into the record and back to the provider, and neither takes a broken letter.
    id: call.id.toWellFormed(),
    name: call.name.toWellFormed(),
    args: call.args,
    complete: whole(call),
    mixed: call.mixed,
  }));
}

/**
 * OpenAI chat completions, also as local servers send them. The end signal is a `finish_reason`. It covers all calls at
 * once: there is no signal for a single call. Some servers say `stop` where others say `tool_calls`.
 */
export class OpenAiWire implements WireReader {
  static readonly signal = "finish_reason of the choice";
  readonly #open = new Map<number | string, OpenCall>();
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
    const place = typeof piece.index === "number" ? piece.index : id;
    let call = this.#open.get(place);
    if (call === undefined) {
      call = { id: "", name: "", args: "", closed: false, mixed: false };
      this.#open.set(place, call);
    }
    // A second ID or name at the same position, or a piece after the end, belongs to another call.
    const name = text(called?.name);
    if (id !== "" && call.id !== "" && id !== call.id) call.mixed = true;
    if (name !== "" && call.name !== "" && name !== call.name) call.mixed = true;
    if (this.#finish !== null) call.mixed = true;
    call.id ||= id;
    call.name ||= name;
    call.args += argumentText(called?.arguments);
  }

  report(tooLarge: boolean): WireReport {
    const whole = ["tool_calls", "function_call", "stop"].includes(this.#finish ?? "");
    return {
      calls: calls(this.#open.values(), () => whole),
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
