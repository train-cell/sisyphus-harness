/**
 * The webhook receiver (plan H9 "Standard Webhooks HMAC-SHA256 verified ingress"). A request is refused by its method, its route, its
 * headers and its declared size before anything is read. Its body is read under a size limit and a time limit, verified over the raw
 * bytes, and only then parsed. An accepted event is written to the one outbox target of its hook, under a key made of the hook and the
 * request ID. So each ID is accepted once, also after a restart of the kernel, and a copy with another body is refused.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Clock } from "@harness/cron";
import {
  CommandConflictError,
  ContractError,
  type JsonValue,
  type KernelClient,
  KernelError,
  parseStrict,
} from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { switchOf } from "../core/switch.ts";
import { checkHooks, type HookConfig } from "./config.ts";
import type { KeySource } from "./secret.ts";
import { verify } from "./signature.ts";

/** The most bytes of one webhook body. Anything larger is refused before it is read. */
export const MOST_BYTES = 64 * 1024;
/** The most time the whole request may take. Node ends a request that is slower than this with 408. */
export const TIME_LIMIT_MS = 5_000;

export interface WebhookOptions {
  /** The owner's switch. Off unless it is true; anything else is refused. */
  readonly enabled?: unknown;
  readonly kernel: KernelClient;
  readonly hooks: readonly HookConfig[];
  readonly keys: KeySource;
  readonly clock: Clock;
  /** Loopback only: 127.0.0.1 or ::1. */
  readonly host?: string;
  /** 0 asks the system for a free port. */
  readonly port?: number;
  readonly maxBytes?: number;
  readonly timeLimitMs?: number;
}

export interface WebhookServer {
  readonly url: string;
  close(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const ROUTE = /^\/hooks\/([a-z][a-z0-9-]{0,39})$/;
const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const JSON_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const COUNTED = [
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
  "content-length",
  "content-type",
];

const STATUS: Readonly<Record<string, number>> = {
  ERR_WEBHOOK_SIGNATURE: 401,
  ERR_WEBHOOK_TIME: 401,
  ERR_WEBHOOK_HEADERS: 400,
  ERR_HEADER_TWICE: 400,
  ERR_WEBHOOK_BODY: 400,
  ERR_WEBHOOK_ID: 400,
  ERR_TOO_LARGE: 413,
  ERR_CONTENT_TYPE: 415,
  ERR_NOT_FOUND: 404,
  ERR_METHOD: 405,
  ERR_WEBHOOK_KEY_UNAVAILABLE: 503,
  ERR_WEBHOOK_REPLAY: 409,
  ERR_KERNEL_UNAVAILABLE: 503,
};

export async function startWebhooks(options: WebhookOptions): Promise<WebhookServer> {
  if (!switchOf(options.enabled))
    throw new GatewayError("ERR_WEBHOOK_OFF", "webhooks are off; the owner has to turn them on");
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host))
    throw new GatewayError("ERR_WEBHOOK_BIND", "webhooks listen on loopback only");
  const hooks = checkHooks(options.hooks);
  const maxBytes = options.maxBytes ?? MOST_BYTES;
  const timeLimitMs = options.timeLimitMs ?? TIME_LIMIT_MS;
  const server: Server = createServer(
    { requestTimeout: timeLimitMs, headersTimeout: timeLimitMs, keepAliveTimeout: 1_000 },
    (request, response) => {
      void serve(request, response, options, hooks, maxBytes);
    },
  );
  await new Promise<void>((done) => server.listen(options.port ?? 0, host, done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host === "::1" ? "[::1]" : host}:${port}`,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  options: WebhookOptions,
  hooks: ReadonlyMap<string, HookConfig>,
  maxBytes: number,
): Promise<void> {
  try {
    const outcome = await accept(request, options, hooks, maxBytes);
    send(response, 200, outcome);
  } catch (error) {
    failWith(response, request, error);
    // A bug of ours is not hidden behind an answer: it is thrown again, so that it stops the run and is seen.
    if (!(error instanceof GatewayError) && !(error instanceof KernelError)) throw error;
  }
}

async function accept(
  request: IncomingMessage,
  options: WebhookOptions,
  hooks: ReadonlyMap<string, HookConfig>,
  maxBytes: number,
): Promise<Record<string, JsonValue>> {
  if (request.method !== "POST") throw new GatewayError("ERR_METHOD", "only POST is used here");
  const match = ROUTE.exec(request.url ?? "");
  const hook = match?.[1] === undefined ? undefined : hooks.get(match[1]);
  if (hook === undefined) throw new GatewayError("ERR_NOT_FOUND", "there is no such hook");
  for (const name of COUNTED) {
    if (rawValues(request, name).length > 1)
      throw new GatewayError("ERR_HEADER_TWICE", `there is more than one ${name}`);
  }
  if (!JSON_TYPE.test(oneHeader(request, "content-type") ?? ""))
    throw new GatewayError("ERR_CONTENT_TYPE", "the body has to be application/json");
  const declared = oneHeader(request, "content-length");
  if (declared !== undefined) {
    if (!/^[0-9]{1,12}$/.test(declared))
      throw new GatewayError("ERR_WEBHOOK_HEADERS", "content-length is a number");
    if (Number(declared) > maxBytes)
      throw new GatewayError("ERR_TOO_LARGE", "the body is larger than the limit");
  }
  const id = oneHeader(request, "webhook-id");
  const timestamp = oneHeader(request, "webhook-timestamp");
  const signatures = oneHeader(request, "webhook-signature");
  if (id === undefined || timestamp === undefined || signatures === undefined)
    throw new GatewayError(
      "ERR_WEBHOOK_HEADERS",
      "a webhook needs its id, its time and its signature",
    );
  if (!ID.test(id)) throw new GatewayError("ERR_WEBHOOK_ID", "the id of the webhook is not a name");
  const body = await readBody(request, maxBytes);
  const keys = await options.keys.keysOf(hook.secret);
  const nowSeconds = Math.floor(options.clock.now().getTime() / 1000);
  verify({ id, timestamp, body, signatures }, keys, nowSeconds);
  const event = parsedObject(body, maxBytes);
  try {
    const { created } = await options.kernel.call("ledger.outbox_enqueue", {
      target: hook.target,
      key: `wh:${hook.name}:${id}`,
      // The time is left out on purpose: a redelivery of the same event carries a new time, and it must stay the same row.
      payload: { hook: hook.name, id, event },
      next_retry_utc: options.clock.now().toISOString(),
    });
    return created ? { accepted: true } : { duplicate: true };
  } catch (error) {
    if (error instanceof CommandConflictError)
      throw new GatewayError(
        "ERR_WEBHOOK_REPLAY",
        "this id came with another body before; nothing changed",
      );
    throw error;
  }
}

/** The one value of a header. Node gives a list for a few headers, and a list is refused as a repeated header. */
function oneHeader(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value))
    throw new GatewayError("ERR_HEADER_TWICE", `there is more than one ${name}`);
  return value;
}

function rawValues(request: IncomingMessage, name: string): string[] {
  const wanted = name.toLowerCase();
  const found: string[] = [];
  for (let at = 0; at + 1 < request.rawHeaders.length; at += 2) {
    if ((request.rawHeaders[at] ?? "").toLowerCase() === wanted)
      found.push(request.rawHeaders[at + 1] ?? "");
  }
  return found;
}

/** Reads the body up to the limit. Past it the read stops, and the caller answers 413 and closes the connection. */
function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const pieces: Buffer[] = [];
    let size = 0;
    let refused = false;
    request.on("data", (piece: Buffer) => {
      if (refused) return;
      size += piece.length;
      if (size > maxBytes) {
        refused = true;
        fail(new GatewayError("ERR_TOO_LARGE", "the body is larger than the limit"));
        return;
      }
      pieces.push(piece);
    });
    request.on("end", () => {
      if (!refused) done(Buffer.concat(pieces));
    });
    request.on("error", fail);
  });
}

function parsedObject(body: Buffer, maxBytes: number): JsonValue {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new GatewayError("ERR_WEBHOOK_BODY", "the body is not UTF-8");
  }
  let value: JsonValue;
  try {
    value = parseStrict(text, maxBytes);
  } catch (error) {
    if (error instanceof ContractError)
      throw new GatewayError("ERR_WEBHOOK_BODY", "the body is not strict JSON");
    throw error;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new GatewayError("ERR_WEBHOOK_BODY", "the body has to be a JSON object");
  return value;
}

function send(response: ServerResponse, status: number, body: Record<string, JsonValue>): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function failWith(response: ServerResponse, request: IncomingMessage, error: unknown): void {
  // A kernel that is not running is a state of the machine, so it is answered as unavailable.
  const code =
    error instanceof GatewayError
      ? error.code
      : error instanceof KernelError
        ? "ERR_KERNEL_UNAVAILABLE"
        : "ERR_INTERNAL";
  const status = STATUS[code] ?? 500;
  const message =
    error instanceof GatewayError
      ? error.message.replace(`${code}: `, "")
      : "the webhook could not be handled";
  if (status === 413) {
    // The rest of a body that is too large is not read: the connection ends with the answer.
    response.writeHead(status, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify({ error: { code, message } }), () => request.socket.destroy());
    return;
  }
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify({ error: { code, message } }));
}
