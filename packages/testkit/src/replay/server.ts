/**
 * HTTP front end: an OpenAI-compatible server (/v1/chat/completions, /v1/responses, /v1/models) and the Anthropic
 * Messages stream (/v1/messages), all on 127.0.0.1 and a free port (plan §11.3, H11). They serve the
 * same cassette as the in-process stream, so a real adapter can be tested end to end without a model.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseStrict } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import type { Cassette, Finish, Turn } from "./cassette.ts";
import {
  type Endpoint,
  message,
  type NeutralMessage,
  type NeutralTool,
  type ReplayRequest,
  textOf,
} from "./neutral.ts";
import { type PlayedTurn, ReplayPlayer } from "./player.ts";
import { responsesMessages, responsesStream, responsesTools } from "./responses.ts";
import { anthropicStream, openaiStream, type StreamInput, type WireEvent } from "./sse.ts";
import { defaultSleep } from "./stream.ts";
import { normalizeUsage } from "./usage.ts";

export interface ReplayServerOptions {
  /** 0 asks the system for a free port, which is the default. */
  port?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  /** The computer to which this server hands the words on, told in the form of Ollama. Without it the model is on this computer. */
  handsOnTo?: string;
}

export interface ReplayServer {
  readonly url: string;
  readonly port: number;
  readonly player: ReplayPlayer;
  /** The same server at the same address, with another cassette from now on. The player before keeps what it was asked. */
  goOn(cassette: Cassette): ReplayServer;
  close(): Promise<void>;
}

const MAX_BODY = 4 * 1024 * 1024;
type Json = Record<string, unknown>;

/** The stable code of an error from this package or from the strict reader. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_REPLAY_INTERNAL";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "the request failed";
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const piece = chunk as Buffer;
    size += piece.length;
    if (size > MAX_BODY)
      throw new TestkitError("ERR_JSON_SIZE", "the request body is larger than 4 MiB");
    chunks.push(piece);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function openaiMessages(raw: unknown[]): NeutralMessage[] {
  return raw.filter(isObject).map((item) => {
    const role = item.role;
    if (role === "tool") {
      return message("tool", textOf(item.content), {
        toolCallId: String(item.tool_call_id ?? ""),
        toolName: null,
      });
    }
    const calls = Array.isArray(item.tool_calls)
      ? item.tool_calls.filter(isObject).map((call) => {
          const fn = isObject(call.function) ? call.function : {};
          return {
            id: String(call.id ?? ""),
            name: String(fn.name ?? ""),
            arguments: String(fn.arguments ?? ""),
          };
        })
      : [];
    const mapped =
      role === "system" || role === "developer"
        ? "system"
        : role === "assistant"
          ? "assistant"
          : "user";
    return message(mapped, textOf(item.content), { toolCalls: calls });
  });
}

function openaiTools(raw: unknown): NeutralTool[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObject).map((tool) => {
    const fn = isObject(tool.function) ? tool.function : {};
    return {
      name: String(fn.name ?? ""),
      description: String(fn.description ?? ""),
      parameters: fn.parameters ?? {},
    };
  });
}

function anthropicMessages(system: unknown, raw: unknown[]): NeutralMessage[] {
  const out: NeutralMessage[] = [];
  if (system !== undefined) out.push(message("system", textOf(system)));
  for (const item of raw.filter(isObject)) {
    const content = item.content;
    if (item.role === "assistant") {
      const blocks = Array.isArray(content) ? content.filter(isObject) : [];
      const calls = blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: String(block.id ?? ""),
          name: String(block.name ?? ""),
          arguments: JSON.stringify(block.input ?? {}),
        }));
      out.push(message("assistant", textOf(content), { toolCalls: calls }));
      continue;
    }
    const blocks = Array.isArray(content) ? content.filter(isObject) : [];
    const results = blocks.filter((block) => block.type === "tool_result");
    for (const result of results) {
      out.push(
        message("tool", textOf(result.content), { toolCallId: String(result.tool_use_id ?? "") }),
      );
    }
    const text = Array.isArray(content)
      ? blocks.filter((block) => block.type !== "tool_result")
      : content;
    if (results.length === 0 || (Array.isArray(text) ? text.length > 0 : text !== "")) {
      out.push(message("user", textOf(text)));
    }
  }
  return out;
}

function anthropicTools(raw: unknown): NeutralTool[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObject).map((tool) => ({
    name: String(tool.name ?? ""),
    description: String(tool.description ?? ""),
    parameters: tool.input_schema ?? {},
  }));
}

/** The options that a cassette test may ask about, under the names of the in-process stream. */
function optionsOf(source: Endpoint, body: Json): Record<string, unknown> {
  const effort = isObject(body.reasoning) ? body.reasoning.effort : undefined;
  const found: Record<string, unknown> = {
    maxTokens: body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens,
    temperature: body.temperature,
    reasoning: {
      openai: body.reasoning_effort,
      "openai-responses": effort,
      anthropic: body.thinking,
    }[source],
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined));
}

function requestFrom(source: Endpoint, body: Json): ReplayRequest {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (source === "openai-responses") {
    return {
      source,
      model: String(body.model ?? ""),
      messages: responsesMessages(body.input),
      tools: responsesTools(body.tools),
      options: optionsOf(source, body),
    };
  }
  if (source === "openai") {
    return {
      source,
      model: String(body.model ?? ""),
      messages: openaiMessages(messages),
      tools: openaiTools(body.tools),
      options: optionsOf(source, body),
    };
  }
  return {
    source,
    model: String(body.model ?? ""),
    messages: anthropicMessages(body.system, messages),
    tools: anthropicTools(body.tools),
    options: optionsOf(source, body),
  };
}

const ANTHROPIC_ERRORS: Readonly<Record<number, string>> = {
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  413: "request_too_large",
  429: "rate_limit_error",
  529: "overloaded_error",
};

function errorBody(source: Endpoint, finish: Extract<Finish, { kind: "error" }>): Json {
  const { status } = finish;
  // Clients read the type too: a refused key must not look like a fault of the server.
  if (source === "anthropic") {
    const type =
      ANTHROPIC_ERRORS[status] ?? (status >= 500 ? "api_error" : "invalid_request_error");
    return { type: "error", error: { type, message: finish.message } };
  }
  const type =
    status === 429 ? "rate_limit_error" : status >= 500 ? "server_error" : "invalid_request_error";
  return { error: { message: finish.message, type, code: String(finish.status) } };
}

function errorHeaders(finish: Extract<Finish, { kind: "error" }>): Record<string, string> {
  if (finish.retryAfterMs === null) return {};
  return {
    "retry-after": String(Math.ceil(finish.retryAfterMs / 1000)),
    "retry-after-ms": String(finish.retryAfterMs),
  };
}

interface Form {
  readonly path: string;
  readonly idBegin: string;
  readonly stream: (input: StreamInput) => WireEvent[];
}
const FORMS: Readonly<Record<Endpoint, Form>> = {
  openai: { path: "/v1/chat/completions", idBegin: "chatcmpl-replay-", stream: openaiStream },
  "openai-responses": {
    path: "/v1/responses",
    idBegin: "resp_replay_",
    stream: responsesStream,
  },
  anthropic: { path: "/v1/messages", idBegin: "msg_replay_", stream: anthropicStream },
};
const ENDPOINTS = Object.keys(FORMS) as Endpoint[];

export async function startReplayServer(
  first: Cassette,
  options: ReplayServerOptions = {},
): Promise<ReplayServer> {
  let cassette = first;
  let player = new ReplayPlayer(first);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;

  const play = async (source: Endpoint, body: Json, response: ServerResponse): Promise<void> => {
    if (body.stream !== true) {
      sendJson(response, 400, {
        error: { code: "ERR_REPLAY_STREAM_REQUIRED", message: "the replay server streams only" },
      });
      return;
    }
    let played: PlayedTurn;
    try {
      played = player.next(requestFrom(source, body));
    } catch (error) {
      const code = error instanceof TestkitError ? error.code : "ERR_REPLAY";
      // Not 5xx: clients try those again, and a cassette that is used up stays used up.
      sendJson(response, 400, {
        error: { code, message: error instanceof Error ? error.message : "replay failed" },
      });
      return;
    }
    const turn: Turn = played.turn;
    if (turn.finish.kind === "error") {
      sendJson(
        response,
        turn.finish.status,
        errorBody(source, turn.finish),
        errorHeaders(turn.finish),
      );
      return;
    }
    const { idBegin, stream } = FORMS[source];
    const input: StreamInput = {
      turn,
      id: `${idBegin}${played.requestNumber}`,
      model: cassette.model.id,
      created: Math.floor(now() / 1000),
      counts: turn.usage === null ? null : normalizeUsage(turn.usage),
      cut: turn.finish.kind === "cut",
    };
    await writeEvents(response, stream(input), input.cut, sleep);
  };

  const server: Server = createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      const code = codeOf(error);
      const status = code === "ERR_JSON_SIZE" ? 413 : 400;
      if (!response.headersSent)
        sendJson(response, status, { error: { code, message: messageOf(error) } });
      else response.destroy();
    });
  });

  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = (request.url ?? "").split("?")[0];
    if (request.method === "GET" && path === "/v1/models") {
      sendJson(response, 200, {
        object: "list",
        data: [
          { id: cassette.model.id, object: "model", created: 0, owned_by: cassette.model.provider },
        ],
      });
      return;
    }
    if (request.method === "GET" && path === "/api/tags" && options.handsOnTo !== undefined) {
      const { id } = cassette.model;
      sendJson(response, 200, {
        models: [{ name: id, model: id, remote_host: options.handsOnTo }],
      });
      return;
    }
    const source = ENDPOINTS.find((one) => FORMS[one].path === path);
    if (source === undefined) {
      sendJson(response, 404, {
        error: { code: "ERR_REPLAY_NOT_FOUND", message: `no route ${path}` },
      });
      return;
    }
    if (request.method !== "POST") {
      sendJson(response, 405, { error: { code: "ERR_REPLAY_METHOD", message: "use POST" } });
      return;
    }
    const text = await readBody(request);
    const parsed: unknown = parseStrict(text);
    if (!isObject(parsed))
      throw new TestkitError("ERR_JSON_SYNTAX", "the body must be a JSON object");
    await play(source, parsed, response);
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const seen = (): ReplayServer => ({
    url: `http://127.0.0.1:${port}`,
    port,
    player,
    goOn(next) {
      cassette = next;
      player = new ReplayPlayer(next);
      return seen();
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        // Closed is closed, whoever asks for it once more.
        if (!server.listening) return resolve();
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  });
  return seen();
}

/**
 * Writes the events with their delays. A cut stream is flushed and then the connection is dropped, so
 * the client sees the bytes that were sent and no end of the response.
 */
async function writeEvents(
  response: ServerResponse,
  events: WireEvent[],
  cut: boolean,
  sleep: (ms: number, signal: AbortSignal | undefined) => Promise<void>,
): Promise<void> {
  // Nobody reads the rest after the client has gone or the server was closed, so nobody waits for it.
  const gone = new AbortController();
  response.once("close", () => gone.abort());
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const event of events) {
    if (event.delayMs > 0) await sleep(event.delayMs, gone.signal);
    if (response.destroyed) return;
    response.write(event.text);
  }
  if (cut) {
    await new Promise<void>((resolve) => response.write("", () => resolve()));
    response.destroy();
    return;
  }
  response.end();
}
