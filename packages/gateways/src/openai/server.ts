/**
 * The local API in the form of the OpenAI API (plan H9, C, D42). It listens on this computer alone. Every request needs a token that the owner
 * has made for one program, and the kernel is asked about it each time, so a token that was taken back is worth nothing at once. The API is a
 * caller like any other one: it begins runs, and it approves nothing.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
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
import { answer } from "./answer.ts";
import { AUTOMATIC, type ChatWish, readChat } from "./chat.ts";
import { ApiError, asApiError, sendError, wrongArgument } from "./errors.ts";
import { checkCaller } from "./guard.ts";
import type { ApiPorts } from "./ports.ts";
import { isKnownToken } from "./tokens.ts";
import { Stream, WholeAnswer, type Writer } from "./writers.ts";

/** The most bytes of one request (plan C: 1 MiB). */
export const MOST_BYTES = 1024 * 1024;
/** So long a request may take to come in. The answer may take as long as the run. */
export const TIME_LIMIT_MS = 10_000;
/** So many runs work for callers at the same time. The next one is told to come back. */
export const MOST_AT_ONCE = 4;

export interface LocalApiOptions {
  readonly kernel: KernelClient;
  readonly ports: ApiPorts;
  readonly clock: Clock;
  /** What went wrong, for the log of the program. It has no text of a conversation and no token. */
  readonly note: (trouble: Trouble) => void;
  readonly port?: number | undefined;
  readonly maxBytes?: number;
  readonly timeLimitMs?: number;
  readonly atOnce?: number;
}

interface Serving extends LocalApiOptions {
  /** Ends when the server stops. */
  readonly stops: AbortSignal;
  readonly working: Set<Promise<void>>;
}

export async function startLocalApi(options: LocalApiOptions): Promise<Door> {
  if (!(await isOn(options.kernel, GATEWAY_FLAGS.api)))
    throw new GatewayError("ERR_API_OFF", "the local API is off; the owner has to turn it on");
  const stop = new AbortController();
  const serving: Serving = { ...options, stops: stop.signal, working: new Set() };
  const door = await openDoor({
    ports: portsFor(options.port),
    timeLimitMs: options.timeLimitMs ?? TIME_LIMIT_MS,
    note: options.note,
    fail: (response) =>
      sendError(
        response,
        new ApiError({
          ...{ status: 500, code: "internal_error", hasBegun: true },
          message: "this server made a mistake, and it is written down there",
        }),
      ),
    serve: (request, response, port) => serve(request, response, port, serving),
  });
  return {
    ...door,
    /** A run whose caller loses its answer here is stopped before the server is gone. */
    close: async () => {
      stop.abort();
      await door.close();
      await Promise.allSettled(serving.working);
    },
  };
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
  serving: Serving,
): Promise<void> {
  try {
    await route(request, response, port, serving);
  } catch (error) {
    if (response.destroyed || request.socket.destroyed) return;
    sendError(response, refusalOf(error, serving.note));
  }
}

function refusalOf(error: unknown, note: LocalApiOptions["note"], hasBegun = false): ApiError {
  const known = asApiError(error);
  if (known !== undefined) return known;
  if (!(error instanceof KernelError)) throw error;
  if (isAboutTheForm(error))
    return new ApiError({
      ...{ status: 400, code: "invalid_request" },
      message: "a run cannot begin with this request",
    });
  note({ what: "request_failed", code: error.code, detail: error.message });
  return new ApiError({
    ...{ status: 503, code: "service_unavailable", hasBegun },
    message: "the kernel gives no answer now",
  });
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
  serving: Serving,
): Promise<void> {
  checkCaller(request, port);
  const target = request.url ?? "";
  if (target.includes("?"))
    throw new ApiError({
      ...{ status: 400, code: "query_not_allowed" },
      message: "nothing is read from the address, and a token never belongs there",
    });
  if (target === "/v1/models") {
    allowOnly("GET", request);
    await admit(request, serving);
    return sendJson(response, 200, await modelList(serving));
  }
  if (target === "/v1/chat/completions") {
    allowOnly("POST", request);
    await admit(request, serving);
    checkJsonType(request);
    const maxBytes = serving.maxBytes ?? MOST_BYTES;
    checkDeclaredLength(request, maxBytes);
    const wish = readChat(objectIn(await readBounded(request, maxBytes), maxBytes));
    return chat(response, wish, serving);
  }
  throw new ApiError({
    ...{ status: 404, code: "unknown_url" },
    message: "there is no such address. This server has /v1/models and /v1/chat/completions",
  });
}

function allowOnly(method: string, request: IncomingMessage): void {
  if (request.method !== method)
    throw new ApiError({
      ...{ status: 405, code: "method_not_allowed" },
      message: `only ${method} is used here`,
    });
}

/** The switch and the token, both as the kernel has them now. */
async function admit(request: IncomingMessage, { kernel }: Serving): Promise<void> {
  if (!(await isOn(kernel, GATEWAY_FLAGS.api)))
    throw new ApiError({
      ...{ status: 403, code: "api_off" },
      message: "the owner has turned this API off",
    });
  const [, token] =
    /^Bearer ([\x21-\x7e]{1,200})$/i.exec(headerOf(request, "authorization") ?? "") ?? [];
  if (token === undefined || !(await isKnownToken(kernel, token)))
    throw new ApiError({
      ...{ status: 401, code: "invalid_api_key" },
      message: "the token is missing or not valid. The owner makes one for each program",
    });
}

async function modelList({ ports }: Serving): Promise<object> {
  const line = ({ id, created }: { id: string; created: number }, owned_by: string) => ({
    ...{ id, object: "model", created, owned_by },
  });
  const models = await ports.models();
  return {
    object: "list",
    data: [
      line({ id: AUTOMATIC, created: models[0]?.created ?? 0 }, ports.command),
      ...models.map((one) => line(one, one.id.split("/")[0] ?? ports.command)),
    ],
  };
}

/** What only the server knows about a request: which models and tools there are. */
async function checkNames({ model, tools }: ChatWish, { ports }: Serving): Promise<void> {
  const other = tools?.find((name) => !ports.tools.includes(name));
  if (other !== undefined)
    throw wrongArgument(
      "tools",
      `the harness has no tool with this name to choose. It has ${ports.tools.join(", ")}`,
    );
  if (model === null || (await ports.models()).some(({ id }) => id === model)) return;
  throw new ApiError({
    ...{ status: 404, code: "model_not_found", param: "model" },
    message: `this model is not set up here. GET /v1/models has the list, and "${AUTOMATIC}" leaves the choice to this server`,
  });
}

async function chat(response: ServerResponse, wish: ChatWish, serving: Serving): Promise<void> {
  await checkNames(wish, serving);
  const { kernel, ports, clock, note, stops, working, atOnce = MOST_AT_ONCE } = serving;
  if (stops.aborted) return;
  if (working.size >= atOnce)
    throw new ApiError({
      ...{ status: 429, code: "rate_limit_exceeded" },
      message: `${atOnce} runs work for programs already. Try again when one of them has ended`,
    });
  const gone = new AbortController();
  response.once("close", () => gone.abort());
  const headers = {
    ...(wish.unused.length === 0 ? {} : { "x-not-used": wish.unused.join(", ") }),
  };
  const options = { response, headers, created: Math.floor(clock.now().getTime() / 1000) };
  const writer: Writer = wish.isStream
    ? new Stream(options, wish.withUsage)
    : new WholeAnswer(options);
  const signal = AbortSignal.any([gone.signal, stops]);
  let hasBegun = false;
  const begun = () => {
    hasBegun = true;
  };
  const parts = { kernel, ports, wish, listener: writer, signal, note, begun };
  const work = answer(parts).then((ending) => writer.end(ending));
  const over = work.then(
    () => undefined,
    () => undefined, // intentionally ignored: `work` reports it below
  );
  working.add(over);
  try {
    await work;
  } catch (error) {
    if (signal.aborted) return;
    const refusal = refusalOf(error, note, hasBegun);
    if (!writer.fail(refusal)) throw refusal;
  } finally {
    working.delete(over);
  }
}
