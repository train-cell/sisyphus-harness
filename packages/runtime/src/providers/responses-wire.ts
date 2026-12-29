/**
 * Reads the raw events of `/v1/responses`, the newer form of OpenAI, as strictly as `wire.ts` reads the other two. An answer is a list of
 * items, each at a place of its own (`output_index`), and the pieces of several calls may come mixed. The events, their members, the reasons of
 * `incomplete` and the codes of `failed` are those of https://developers.openai.com/api/reference/resources/responses/streaming-events (read on
 * 2026-12-28).
 */
import type { WireReport } from "./types.ts";
import { type Counts, responsesCounts } from "./usage.ts";
import {
  argumentText,
  calls,
  type Fields,
  fields,
  type OpenCall,
  text,
  type WireReader,
} from "./wire.ts";

/** The kinds of a call, and where its arguments stand. Nobody offers a tool of the second kind, but a call that is lost is not refused. */
const CALLS: Readonly<Record<string, string>> = {
  function_call: "arguments",
  custom_tool_call: "input",
};
const ENDS = ["completed", "incomplete", "failed"] as const;
type End = (typeof ENDS)[number];
/** Of the codes for a failure on that page these pass. After every other one the same request fails the same way. That is our reading: the page only names them. */
const PASSING: readonly (string | null)[] = [
  ...[null, "server_error", "rate_limit_exceeded", "vector_store_timeout"],
];

interface ItemCall extends OpenCall {
  /** What the provider says that all the pieces are together. */
  whole: string;
}

/**
 * The response has ended with one of three events. A call is whole when its own item was done and the response was completed: an item that the
 * output limit cut is done as well. A response that is completed while a call is still open has lost something on the way.
 */
export class ResponsesWire implements WireReader {
  static readonly signal = "response.output_item.done of the call, then response.completed";
  readonly #open = new Map<number | string, ItemCall>();
  #end: End | null = null;
  #finish: string | null = null;
  #usage: Counts | null = null;

  read(raw: unknown): void {
    const event = fields(raw);
    if (event === null) return;
    const item = fields(event.item);
    // Without a place the ID of the item says which one it is.
    const place =
      typeof event.output_index === "number"
        ? event.output_index
        : text(event.item_id) || text(item?.id);
    const call = this.#open.get(place);
    switch (event.type) {
      case "response.output_item.added":
        if (call !== undefined) call.mixed = true;
        else this.#begin(place, item);
        break;
      case "response.function_call_arguments.delta":
        if (call === undefined) break;
        if (call.closed || this.#end !== null) call.mixed = true;
        call.args += argumentText(event.delta);
        break;
      case "response.function_call_arguments.done":
        if (call !== undefined) this.#says(call, event.arguments);
        break;
      case "response.output_item.done":
        this.#close(call ?? this.#begin(place, item), item);
        break;
      case "response.completed":
      case "response.incomplete":
      case "response.failed":
        this.#ends(event.type.slice("response.".length) as End, fields(event.response));
        break;
    }
  }

  #begin(place: number | string, item: Fields | null): ItemCall | null {
    const member = CALLS[text(item?.type)];
    if (item === null || member === undefined) return null;
    const call: ItemCall = {
      ...{ id: text(item.call_id), name: text(item.name), args: "" },
      ...{ closed: false, mixed: false, whole: argumentText(item[member]) },
    };
    this.#open.set(place, call);
    return call;
  }

  /** The last word on the arguments. Some servers leave it empty after the pieces. */
  #says(call: ItemCall, given: unknown): void {
    const whole = argumentText(given);
    if (whole === "") return;
    if (call.whole !== "" && call.whole !== whole) call.mixed = true;
    call.whole = whole;
  }

  #close(call: ItemCall | null, item: Fields | null): void {
    if (call === null || item === null) return;
    // Another call than the one that began here, or its second end.
    if (call.closed || text(item.call_id) !== call.id || text(item.name) !== call.name)
      call.mixed = true;
    this.#says(call, item[CALLS[text(item.type)] ?? ""]);
    call.closed = true;
  }

  #ends(named: End, response: Fields | null): void {
    // The state in the response counts, as it does for whoever asks for it without a stream.
    const end = ENDS.find((one) => one === response?.status) ?? named;
    const why =
      end === "incomplete"
        ? fields(response?.incomplete_details)?.reason
        : end === "failed"
          ? fields(response?.error)?.code
          : null;
    this.#end = end;
    this.#finish = text(why) || end;
    this.#usage = responsesCounts(response?.usage);
  }

  report(tooLarge: boolean): WireReport {
    const open = [...this.#open.values()];
    for (const call of open) {
      if (call.args === "") call.args = call.whole;
      else if (call.whole !== "" && call.whole !== call.args) call.mixed = true;
    }
    const isCompleted = this.#end === "completed";
    const ended = isCompleted
      ? open.every(({ closed }) => closed)
      : this.#end === "incomplete" ||
        (this.#end === "failed" &&
          !PASSING.includes(this.#finish === "failed" ? null : this.#finish));
    return {
      calls: calls(open, ({ closed }) => closed && isCompleted),
      ended,
      finish: this.#finish,
      cutByLength: this.#end === "incomplete" && this.#finish === "max_output_tokens",
      tooLarge,
      usage: this.#usage,
    };
  }
}
