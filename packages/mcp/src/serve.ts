/**
 * Our own side as a server (plan M8.2, H4): the few messages that a client needs to call tools, one JSON text in each line. It offers no
 * resources and no prompts, sends nothing that nobody asked for, and listens nowhere: whoever has started the program speaks with it.
 *
 * The versions are the ones that the client in the lock file knows (`SUPPORTED_PROTOCOL_VERSIONS`). A wrong message is answered and never ends
 * the server, and one that is too long is dropped while it comes.
 */
import type { Readable, Writable } from "node:stream";
import {
  JSON_RPC_ERROR_CODES as CODES,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  type JsonRpcId,
  type JsonRpcRequest,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@earendil-works/pi-mcp";
import type { JsonValue } from "@harness/protocol";
import { oneLine, problems, type Schema } from "@harness/tools";
import { members } from "./content.ts";

/** Much more than a goal needs. */
export const MOST_MESSAGE_BYTES = 1 << 20;
/** Calls at once. A client that asks for more hears no. */
const MOST_CALLS = 16;
const NEWLINE = 0x0a;

export interface ServedTool {
  readonly name: string;
  readonly description: string;
  /** What it takes. Values of another form never come to the tool. */
  readonly inputSchema: Schema;
  readonly annotations?: object;
  readonly call: (values: Values, signal: AbortSignal) => Promise<ServedAnswer>;
}
type Values = { readonly [name: string]: unknown };

export interface ServedAnswer {
  readonly data: { readonly [name: string]: unknown };
  /** The call was refused, and `data` says why. */
  readonly isError?: boolean;
}

export interface ServeOptions {
  readonly info: { readonly name: string; readonly title: string; readonly version: string };
  /** What the client may tell its model about this server. */
  readonly instructions: string;
  readonly tools: readonly ServedTool[];
  readonly input: Readable;
  readonly output: Writable;
  /** What the client hears of an error that no tool has expected. */
  readonly why: (error: unknown) => string;
}

export interface Serving {
  /** The client has gone. */
  readonly closed: Promise<void>;
  /** Ends every call that is open, and waits for that. What a call has begun elsewhere is not its matter. */
  close(): Promise<void>;
}

export function serveTools(options: ServeOptions): Serving {
  const { input, output } = options;
  const { promise: closed, resolve: hasClosed } = Promise.withResolvers<void>();
  const calls = new Map<JsonRpcId, { readonly stop: AbortController; work: Promise<void> }>();
  let isGreeted = false;
  let isFull = false;

  const send = (message: object): void => {
    if (output.destroyed || output.writableEnded) return;
    if (output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)) return;
    // Whoever does not read is not read either, or their questions would fill the memory with answers.
    input.pause();
    if (isFull) return;
    isFull = true;
    output.once("drain", () => {
      isFull = false;
      input.resume();
    });
  };
  const refuse = (id: JsonRpcId | null, code: number, message: string): void =>
    send({ id, error: { code, message } });

  const call = async (id: JsonRpcId, params: Values, signal: AbortSignal): Promise<void> => {
    const tool = options.tools.find(({ name }) => name === params.name);
    if (tool === undefined) return refuse(id, CODES.invalidParams, "there is no such tool");
    const values = params.arguments === undefined ? {} : members(params.arguments);
    if (values === null) return refuse(id, CODES.invalidParams, "arguments is an object");
    const [wrong] = problems(tool.inputSchema, values as JsonValue);
    const answer =
      wrong === undefined
        ? await tool
            .call(values, signal)
            .catch((error: unknown) => ({ data: { problem: options.why(error) }, isError: true }))
        : { data: { problem: oneLine(wrong, 300) }, isError: true };
    // Nobody waits for the answer of a call that was taken back.
    if (signal.aborted) return;
    const { data, isError = false } = answer;
    const content = [{ type: "text", text: JSON.stringify(data) }];
    send({ id, result: { content, structuredContent: data, isError } });
  };

  const asked = ({ id, method, params: given }: JsonRpcRequest) => {
    const params = members(given) ?? {};
    if (method === "ping") return send({ id, result: {} });
    if (method === "initialize") {
      isGreeted = true;
      const { protocolVersion: wanted } = params;
      const isKnown = (SUPPORTED_PROTOCOL_VERSIONS as readonly unknown[]).includes(wanted);
      return send({
        id,
        result: {
          protocolVersion: isKnown ? wanted : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: options.info,
          instructions: options.instructions,
        },
      });
    }
    if (!isGreeted) return refuse(id, CODES.invalidRequest, "initialize comes first");
    if (method === "tools/list") {
      const tools = options.tools.map(({ call: _, ...said }) => said);
      return send({ id, result: { tools } });
    }
    if (method !== "tools/call") return refuse(id, CODES.methodNotFound, "there is no such method");
    if (calls.has(id)) return refuse(id, CODES.invalidRequest, "a call with this id is open");
    if (calls.size >= MOST_CALLS)
      return refuse(id, CODES.invalidRequest, `at most ${MOST_CALLS} calls at once`);
    const one = { stop: new AbortController(), work: Promise.resolve() };
    calls.set(id, one);
    one.work = call(id, params, one.stop.signal).finally(() => calls.delete(id));
  };

  const take = (line: Buffer) => {
    if (line.length === 0) return;
    let message: unknown;
    try {
      message = JSON.parse(line.toString("utf8"));
    } catch {
      return refuse(null, CODES.parseError, "this is no JSON");
    }
    if (isJsonRpcRequest(message)) return asked(message);
    if (isJsonRpcNotification(message)) {
      if (message.method !== "notifications/cancelled") return;
      const { requestId } = members(message.params) ?? {};
      return calls.get(requestId as JsonRpcId)?.stop.abort();
    }
    // This side asks nothing, so an answer has no question.
    if (!isJsonRpcResponse(message)) refuse(null, CODES.invalidRequest, "this is no message");
  };

  const lines = new Lines(take, () =>
    refuse(null, CODES.invalidRequest, `a message has at most ${MOST_MESSAGE_BYTES} bytes`),
  );
  const onData = (chunk: Buffer | string) => lines.add(Buffer.from(chunk));
  const end = () => {
    input.off("data", onData);
    for (const { stop } of calls.values()) stop.abort();
    hasClosed();
  };
  input.on("data", onData);
  input.once("end", end).once("close", end).once("error", end);
  // The client can go in the middle of an answer. Then nobody reads what is still to come.
  output.on("error", end);
  return {
    closed,
    async close() {
      end();
      await Promise.all([...calls.values()].map(({ work }) => work));
    },
  };
}

/** Whole lines out of the pieces of a pipe. Of a line that is too long nothing is kept, and it is told once. */
class Lines {
  readonly #onLine: (line: Buffer) => void;
  readonly #onTooLong: () => void;
  #parts: Buffer[] = [];
  #bytes = 0;
  #isTooLong = false;

  constructor(onLine: (line: Buffer) => void, onTooLong: () => void) {
    this.#onLine = onLine;
    this.#onTooLong = onTooLong;
  }

  add(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(NEWLINE); at >= 0; at = chunk.indexOf(NEWLINE, from)) {
      this.#keep(chunk.subarray(from, at));
      const line = Buffer.concat(this.#parts);
      const isWhole = !this.#isTooLong;
      this.#forget();
      this.#isTooLong = false;
      if (isWhole) this.#onLine(line);
      from = at + 1;
    }
    this.#keep(chunk.subarray(from));
  }

  #keep(part: Buffer): void {
    if (this.#isTooLong || part.length === 0) return;
    this.#bytes += part.length;
    if (this.#bytes <= MOST_MESSAGE_BYTES) return void this.#parts.push(part);
    this.#isTooLong = true;
    this.#forget();
    this.#onTooLong();
  }

  #forget(): void {
    this.#parts = [];
    this.#bytes = 0;
  }
}
