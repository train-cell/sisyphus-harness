/**
 * JSON-RPC as language servers speak it: a head with the length, then the message. The server is a program of somebody else, so
 * nothing that it says is believed without a look, and no question waits for ever.
 */
import { type JsonValue, parseStrict } from "@harness/protocol";
import { type Clock, systemClock } from "@harness/runtime";
import { messageOf, ToolError } from "../errors.ts";
import type { Line } from "./access.ts";

/** A longer message is a mistake of the server, or an attack. */
const MOST_BYTES = 32 << 20;
const MOST_HEAD = 4 << 10;
const SEPARATOR = "\r\n\r\n";
const NOT_KNOWN = -32601;

export type Members = { readonly [name: string]: JsonValue };

/** A member of a value of unknown form, or undefined. */
export function member(value: JsonValue | undefined, ...names: string[]): JsonValue | undefined {
  let at = value;
  for (const name of names) {
    if (typeof at !== "object" || at === null || Array.isArray(at)) return undefined;
    at = Object.hasOwn(at, name) ? at[name] : undefined;
  }
  return at;
}

export function framed(message: JsonValue): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}${SEPARATOR}`, "ascii"), body]);
}

/** Puts the pieces of a stream together. Throws when the stream has no form any more. */
export class Frames {
  #pieces: Buffer[] = [];
  #size = 0;
  /** How many bytes have to be there before another look is worth it. */
  #wanted = 0;

  add(piece: Buffer): JsonValue[] {
    this.#pieces.push(piece);
    this.#size += piece.length;
    if (this.#size < this.#wanted) return [];
    let rest = Buffer.concat(this.#pieces);
    const found: JsonValue[] = [];
    this.#wanted = 0;
    for (;;) {
      const head = rest.indexOf(SEPARATOR);
      if (head === -1 && rest.length <= MOST_HEAD) break;
      const length = /^content-length: *(\d{1,9})\r?$/im.exec(
        rest.subarray(0, Math.min(Math.max(head, 0), MOST_HEAD)).toString("latin1"),
      )?.[1];
      if (length === undefined || Number(length) > MOST_BYTES) {
        throw new ToolError("ERR_CODE_SERVER", "it does not speak the protocol", "none");
      }
      const begin = head + SEPARATOR.length;
      const end = begin + Number(length);
      if (rest.length < end) {
        this.#wanted = end;
        break;
      }
      const message = messageIn(rest.subarray(begin, end).toString("utf8"));
      if (message !== undefined) found.push(message);
      rest = rest.subarray(end);
    }
    this.#pieces = [rest];
    this.#size = rest.length;
    return found;
  }
}

/** One message that is no good JSON takes nobody else with it. Whoever waits for it gives up after a while. */
function messageIn(text: string): JsonValue | undefined {
  try {
    return parseStrict(text, MOST_BYTES);
  } catch {
    // intentionally ignored: see above
    return undefined;
  }
}

/** An error that the server has answered with. */
export class ServerRefusal extends ToolError {
  readonly number: number;

  constructor(number: number, message: string) {
    super("ERR_CODE_SERVER", message, "none");
    this.number = number;
  }
}

export interface RpcOptions {
  readonly line: Line;
  /** What the server says without a question. */
  readonly onNotice: (method: string, params: JsonValue | undefined) => void;
  /** Answers a question of the server, or undefined for one that nobody here knows. */
  readonly answer: (method: string, params: JsonValue | undefined) => JsonValue | undefined;
  readonly clock?: Clock;
}

interface Waiting {
  readonly resolve: (value: JsonValue) => void;
  readonly reject: (error: Error) => void;
}

export class Rpc {
  readonly #options: RpcOptions;
  readonly #clock: Clock;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;
  #sent: Promise<void> = Promise.resolve();
  #why: string | null = null;
  readonly #end = Promise.withResolvers<string>();

  constructor(options: RpcOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    void this.#listen();
  }

  /** Why nothing more comes, or null while the server is there. */
  get ended(): string | null {
    return this.#why;
  }

  /** Comes when the server has ended. */
  get end(): Promise<string> {
    return this.#end.promise;
  }

  async request(
    method: string,
    params: JsonValue,
    limits: { readonly ms: number; readonly signal: AbortSignal },
  ): Promise<JsonValue> {
    if (this.#why !== null) throw gone(this.#why);
    if (limits.signal.aborted) throw stopped();
    const id = this.#next;
    this.#next += 1;
    const answer = Promise.withResolvers<JsonValue>();
    this.#waiting.set(id, answer);
    const giveUp = (error: Error) => {
      answer.reject(error);
      this.#notify("$/cancelRequest", { id });
    };
    const late = () => {
      const text = `it has not answered ${method} in ${limits.ms / 1_000} seconds`;
      giveUp(new ToolError("ERR_CODE_SERVER_SLOW", text, "none"));
    };
    const onAbort = () => giveUp(stopped());
    const stopTimer = this.#clock.after(limits.ms, late);
    limits.signal.addEventListener("abort", onAbort, { once: true });
    try {
      this.#send({ jsonrpc: "2.0", id, method, params });
      return await answer.promise;
    } finally {
      this.#waiting.delete(id);
      stopTimer();
      limits.signal.removeEventListener("abort", onAbort);
    }
  }

  notify(method: string, params: JsonValue): void {
    if (this.#why !== null) throw gone(this.#why);
    this.#notify(method, params);
  }

  /** Ends the program. */
  async close(): Promise<void> {
    this.#finish("it was closed");
    await this.#options.line.close();
  }

  #notify(method: string, params: JsonValue): void {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  /** In the order in which it was said. A server that takes nothing more has ended for us. */
  #send(message: JsonValue): void {
    if (this.#why !== null) return;
    const bytes = framed(message);
    this.#sent = this.#sent
      .then(() => (this.#why === null ? this.#options.line.send(bytes) : undefined))
      .catch((error: unknown) => this.#finish(messageOf(error)));
  }

  async #listen(): Promise<void> {
    const frames = new Frames();
    try {
      while (this.#why === null) {
        const { bytes, why } = await this.#options.line.receive();
        for (const message of frames.add(bytes)) this.#take(message);
        if (why !== null) this.#finish(why);
      }
    } catch (error) {
      this.#finish(messageOf(error));
      // It may still run. Nobody can talk to it any more.
      await this.#options.line.close().catch(() => undefined); // intentionally ignored: the kernel ends it when it is idle
    }
  }

  #take(message: JsonValue): void {
    const method = member(message, "method");
    const id = member(message, "id");
    if (typeof method === "string") {
      const params = member(message, "params");
      if (id === undefined || id === null) {
        this.#options.onNotice(method, params);
        return;
      }
      const result = this.#options.answer(method, params);
      const said =
        result === undefined
          ? { error: { code: NOT_KNOWN, message: "this client does not know it" } }
          : { result };
      this.#send({ jsonrpc: "2.0", id, ...said });
      return;
    }
    const waiting = typeof id === "number" ? this.#waiting.get(id) : undefined;
    // An answer that nobody waits for any more came too late.
    if (waiting === undefined) return;
    const error = member(message, "error");
    if (error === undefined) {
      waiting.resolve(member(message, "result") ?? null);
      return;
    }
    const [number, text] = [member(error, "code"), member(error, "message")];
    waiting.reject(
      new ServerRefusal(
        typeof number === "number" ? number : 0,
        typeof text === "string" ? text : "it gives no reason",
      ),
    );
  }

  #finish(why: string): void {
    if (this.#why !== null) return;
    this.#why = why;
    for (const { reject } of this.#waiting.values()) reject(gone(why));
    this.#waiting.clear();
    this.#end.resolve(why);
  }
}

const stopped = () => new ToolError("ERR_TOOL_STOPPED", "it was stopped", "none");
const gone = (why: string) => new ToolError("ERR_CODE_SERVER_ENDED", why, "none");
