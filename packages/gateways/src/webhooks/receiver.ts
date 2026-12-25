/**
 * The webhook receiver (plan H9 "Standard Webhooks HMAC-SHA256 verified ingress"). A request is refused by its method, its route, its
 * headers, its time and its declared size before anything is read. The kernel says whether the exact bytes of the body are signed, and only
 * then is the body parsed. An accepted message is written into the room of its hook under a key of the hook and the message ID, so each ID
 * counts once, also after a new start, and a copy with another body is refused.
 *
 * The Host of a request is not looked at. The door is on this computer alone, and whoever leads webhooks from outside to it sends the name
 * of his own address. What proves the sender is the signature, and a web page cannot make one.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Clock } from "@harness/cron";
import {
  CommandConflictError,
  type JsonValue,
  type KernelClient,
  KernelError,
} from "@harness/protocol";
import { checkDeclaredLength, isAboutTheForm, objectIn, readBounded } from "../core/body.ts";
import { GatewayError } from "../core/errors.ts";
import {
  checkJsonType,
  type Door,
  headerOf,
  openDoor,
  portsFor,
  sendJson,
  type Trouble,
} from "../core/listen.ts";
import { GATEWAY_FLAGS, isOn } from "../core/switch.ts";
import { type HookConfig, roomOf } from "./config.ts";

/** The most bytes of one webhook body. Anything larger is refused before it is read. */
export const MOST_BYTES = 256 * 1024;
/** The most time the whole request may take. */
export const TIME_LIMIT_MS = 5_000;
/** A webhook whose time is further away than this, before or after now, is refused. */
export const TOLERANCE_SECONDS = 300;

export interface WebhookOptions {
  readonly kernel: KernelClient;
  /** The hooks as they are now. It is asked for each request, so a hook that was taken away is closed at once. */
  readonly hooks: () => Promise<ReadonlyMap<string, HookConfig>>;
  readonly clock: Clock;
  /** What went wrong, for the log of the program. It has no body and no signature. */
  readonly note: (trouble: Trouble) => void;
  /** After a message was written down, so that its jobs need not wait for the next look. */
  readonly arrived?: () => void;
  readonly port?: number | undefined;
  readonly maxBytes?: number;
  readonly timeLimitMs?: number;
}

const ROUTE = /^\/hooks\/([a-z][a-z0-9-]{0,39})$/;
/** A dot would make it unclear where the ID ends in the text that is signed. The kernel refuses it too. */
const ID = /^[!-\-/-~]{1,200}$/;
const SECONDS = /^[0-9]{1,12}$/;
const LONGEST_SIGNATURES = 4_096;

const STATUS: Readonly<Record<string, number>> = {
  ERR_WEBHOOK_SIGNATURE: 401,
  ERR_WEBHOOK_TIME: 401,
  ERR_WEBHOOK_HEADERS: 400,
  ERR_WEBHOOK_ID: 400,
  ERR_HEADER_TWICE: 400,
  ERR_BODY: 400,
  ERR_NOT_FOUND: 404,
  ERR_METHOD: 405,
  ERR_WEBHOOK_REPLAY: 409,
  ERR_TOO_LARGE: 413,
  ERR_CONTENT_TYPE: 415,
  ERR_WEBHOOK_OFF: 503,
  ERR_WEBHOOK_NOT_READY: 503,
  ERR_KERNEL_UNAVAILABLE: 503,
};

export async function startWebhooks(options: WebhookOptions): Promise<Door> {
  if (!(await isOn(options.kernel, GATEWAY_FLAGS.webhooks)))
    throw new GatewayError("ERR_WEBHOOK_OFF", "webhooks are off; the owner has to turn them on");
  return openDoor({
    ports: portsFor(options.port),
    timeLimitMs: options.timeLimitMs ?? TIME_LIMIT_MS,
    note: options.note,
    fail: (response) =>
      refuse(response, new GatewayError("ERR_INTERNAL", "the webhook could not be handled")),
    serve: (request, response) => serve(request, response, options),
  });
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  options: WebhookOptions,
): Promise<void> {
  try {
    const isNew = await accept(request, options);
    sendJson(response, 200, isNew ? { accepted: true } : { duplicate: true });
    if (isNew) options.arrived?.();
  } catch (error) {
    // Whoever has gone needs no answer.
    if (request.socket.destroyed) return;
    refuse(response, asRefusal(error, options.note));
  }
}

function asRefusal(error: unknown, note: WebhookOptions["note"]): GatewayError {
  if (error instanceof GatewayError && Object.hasOwn(STATUS, error.code)) return error;
  if (!(error instanceof KernelError)) throw error;
  if (error instanceof CommandConflictError)
    return new GatewayError(
      "ERR_WEBHOOK_REPLAY",
      "this id came with another body before; nothing changed",
    );
  if (isAboutTheForm(error))
    return new GatewayError("ERR_BODY", "the message cannot be kept in this form");
  if (/^ERR_(?:SECRET|VAULT)/.test(error.code)) {
    // The sender hears only that it can try again later. What is missing is for the owner.
    note({ what: "not_ready", code: error.code, detail: error.message });
    return new GatewayError("ERR_WEBHOOK_NOT_READY", "this hook is not ready yet");
  }
  note({ what: "request_failed", code: error.code, detail: error.message });
  return new GatewayError("ERR_KERNEL_UNAVAILABLE", "nothing can be kept now; try again later");
}

/** True when the message is new. */
async function accept(request: IncomingMessage, options: WebhookOptions): Promise<boolean> {
  const { kernel, hooks, clock, maxBytes = MOST_BYTES } = options;
  const name = ROUTE.exec(request.url ?? "")?.[1];
  const hook = name === undefined ? undefined : (await hooks()).get(name);
  if (hook === undefined) throw new GatewayError("ERR_NOT_FOUND", "there is no such hook");
  if (request.method !== "POST") throw new GatewayError("ERR_METHOD", "only POST is used here");
  checkJsonType(request);
  checkDeclaredLength(request, maxBytes);
  const [id, timestamp, signatures] = ["id", "timestamp", "signature"].map((part) =>
    headerOf(request, `webhook-${part}`),
  );
  if (id === undefined || timestamp === undefined || signatures === undefined)
    throw new GatewayError(
      "ERR_WEBHOOK_HEADERS",
      "a webhook needs webhook-id, webhook-timestamp and webhook-signature",
    );
  if (!ID.test(id)) throw new GatewayError("ERR_WEBHOOK_ID", "the id of the webhook is no name");
  if (!SECONDS.test(timestamp) || signatures.length > LONGEST_SIGNATURES)
    throw new GatewayError("ERR_WEBHOOK_HEADERS", "the time is a number of seconds since 1970");
  checkTime(timestamp, clock);
  if (!(await isOn(kernel, GATEWAY_FLAGS.webhooks)))
    throw new GatewayError("ERR_WEBHOOK_OFF", "webhooks are off");
  const body = await readBounded(request, maxBytes);
  // The body may have taken its time.
  checkTime(timestamp, clock);
  const { is_valid } = await kernel.call("trust.webhook_verify", {
    name: hook.secret,
    id,
    timestamp,
    body_base64: body.toString("base64"),
    signatures,
  });
  if (!is_valid) throw new GatewayError("ERR_WEBHOOK_SIGNATURE", "no signature fits this message");
  const { created } = await kernel.call("ledger.outbox_enqueue", {
    target: roomOf(hook.name),
    key: `wh:${hook.name}:${id}`,
    // Without the time: the same message sent once more has another one, and stays the same row.
    payload: { hook: hook.name, id, event: objectIn(body, maxBytes) },
    next_retry_utc: clock.now().toISOString(),
  });
  return created;
}

function checkTime(timestamp: string, clock: Clock): void {
  const now = Math.floor(clock.now().getTime() / 1000);
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS)
    throw new GatewayError(
      "ERR_WEBHOOK_TIME",
      "the time of the webhook is more than five minutes from now",
    );
}

function refuse(response: ServerResponse, error: GatewayError): void {
  const { code } = error;
  const status = STATUS[code] ?? 500;
  const body: Record<string, JsonValue> = {
    error: { code, message: error.message.replace(`${code}: `, "") },
  };
  sendJson(response, status, body, status === 405 ? { allow: "POST" } : {});
}
