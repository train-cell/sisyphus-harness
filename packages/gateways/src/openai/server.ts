/**
 * The local OpenAI-compatible API (plan H9, C). It listens on 127.0.0.1 and ::1 only, with the same port on both. A request needs the
 * token in its Authorization header, the right Host, no Origin, and no query string. It is off unless the owner switches it on.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type JsonValue, type KernelClient, KernelError, parseStrict } from "@harness/protocol";
import { checkDeclaredLength, readBounded } from "../core/body.ts";
import { GatewayError } from "../core/errors.ts";
import { switchOf } from "../core/switch.ts";
import { checkChatRequest } from "./chat.ts";
import { type ApiError, apiErrorOf, errorBody } from "./errors.ts";
import { checkHost, checkNoBrowser } from "./guard.ts";
import { loadDigest, tokenMatches } from "./token.ts";

/** The most bytes of one request body (plan C: 1 MiB). */
export const MOST_BYTES = 1024 * 1024;
const PAGES_MOST = 50;

export interface LocalApiOptions {
  /** The owner's switch. Off unless it is true. */
  readonly enabled?: unknown;
  readonly kernel: KernelClient;
  /** The file that holds the digest of the token, made by `createToken`. */
  readonly tokenFile: string;
  /** 0 asks the system for a free port; both loopback listeners then share it. */
  readonly port?: number;
  readonly maxBytes?: number;
  readonly timeLimitMs?: number;
}

export interface LocalApi {
  readonly port: number;
  readonly urls: readonly string[];
  close(): Promise<void>;
}

interface Context {
  readonly kernel: KernelClient;
  readonly digest: Buffer;
  readonly port: number;
  readonly maxBytes: number;
}

export async function startLocalApi(options: LocalApiOptions): Promise<LocalApi> {
  if (!switchOf(options.enabled))
    throw new GatewayError(
      "ERR_LOCAL_API_OFF",
      "the local API is off; the owner has to turn it on",
    );
  const digest = await loadDigest(options.tokenFile);
  const timeLimitMs = options.timeLimitMs ?? 5_000;
  const maxBytes = options.maxBytes ?? MOST_BYTES;
  const listen = (host: string, port: number, ctx: () => Context): Promise<Server> =>
    new Promise((done, fail) => {
      const server = createServer(
        { requestTimeout: timeLimitMs, headersTimeout: timeLimitMs, keepAliveTimeout: 1_000 },
        (request, response) => {
          void serve(request, response, ctx());
        },
      );
      server.once("error", fail);
      server.listen(port, host, () => done(server));
    });
  let port = options.port ?? 0;
  const context = (): Context => ({ kernel: options.kernel, digest, port, maxBytes });
  const v4 = await listen("127.0.0.1", port, context);
  port = (v4.address() as AddressInfo).port;
  let v6: Server;
  try {
    v6 = await listen("::1", port, context);
  } catch (error) {
    await new Promise<void>((done) => v4.close(() => done()));
    throw error;
  }
  return {
    port,
    urls: [`http://127.0.0.1:${port}`, `http://[::1]:${port}`],
    close: () =>
      new Promise<void>((done) => {
        let open = 2;
        const one = () => {
          open -= 1;
          if (open === 0) done();
        };
        v4.close(one);
        v6.close(one);
        v4.closeAllConnections();
        v6.closeAllConnections();
      }),
  };
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: Context,
): Promise<void> {
  try {
    await route(request, response, ctx);
  } catch (error) {
    // The client went away before the answer: there is no one to answer.
    if (request.socket.destroyed) return;
    const mapped = error instanceof KernelError ? kernelDown() : apiErrorOf(error);
    if (mapped === undefined) throw error;
    reply(response, mapped, request);
  }
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: Context,
): Promise<void> {
  checkNoBrowser(request.headers.origin);
  checkHost(request.headers.host, ctx.port);
  const target = request.url ?? "";
  // A target that is not a plain path is not one of ours. `//host/...` would be read as another host.
  if (!target.startsWith("/") || target.startsWith("//"))
    throw new GatewayError("ERR_NOT_FOUND", "there is no such route");
  if (target.includes("?") || target.includes("#"))
    throw new GatewayError(
      "ERR_QUERY",
      "no query string is used; the token is never in the address",
    );
  const path = target;
  if (path === "/v1/models") {
    if (request.method !== "GET")
      throw new GatewayError("ERR_METHOD", "use GET for the list of models");
    authenticate(request, ctx);
    return send(response, 200, JSON.stringify(await modelsOf(ctx.kernel)));
  }
  if (path === "/v1/chat/completions") {
    if (request.method !== "POST")
      throw new GatewayError("ERR_METHOD", "use POST for a chat completion");
    authenticate(request, ctx);
    const declared = request.headers["content-type"];
    if (
      typeof declared !== "string" ||
      !/^application\/json(\s*;\s*charset=utf-8)?$/i.test(declared)
    )
      throw new GatewayError("ERR_CONTENT_TYPE", "the body has to be application/json");
    checkDeclaredLength(request, ctx.maxBytes);
    const text = (await readBounded(request, ctx.maxBytes)).toString("utf8");
    checkChatRequest(parseBody(text, ctx.maxBytes));
    throw new GatewayError(
      "ERR_NOT_WIRED",
      "chat completions are not wired to a run yet; the request was checked and nothing was run",
    );
  }
  throw new GatewayError("ERR_NOT_FOUND", "there is no such route");
}

function authenticate(request: IncomingMessage, ctx: Context): void {
  const header = request.headers.authorization;
  const match = typeof header === "string" ? /^Bearer ([^\s]+)$/.exec(header) : null;
  if (match === null || !tokenMatches(match[1] ?? "", ctx.digest))
    throw new GatewayError("ERR_AUTH", "the API key is missing or wrong");
}

function parseBody(text: string, maxBytes: number): JsonValue {
  try {
    return parseStrict(text, maxBytes);
  } catch {
    throw new GatewayError("ERR_BODY", "the body is not strict JSON");
  }
}

/** Lists the profiles of the kernel, every page of them. A profile is what the owner chooses as a model. */
async function modelsOf(kernel: KernelClient): Promise<{ object: "list"; data: unknown[] }> {
  const data: unknown[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MOST; page++) {
    const result = await profilePage(kernel, cursor);
    for (const profile of result.items) {
      data.push({
        id: profile.profile_id,
        object: "model",
        created: Math.floor(Date.parse(profile.updated_at) / 1000),
        owned_by: "harness",
      });
    }
    if (result.next_cursor === null || result.next_cursor === undefined)
      return { object: "list", data };
    cursor = result.next_cursor;
  }
  throw new GatewayError(
    "ERR_KERNEL_UNAVAILABLE",
    "the list of profiles is longer than the pages we read",
  );
}

/** One page of profiles. Its type is the one the kernel names, so a change there is seen here by the compiler. */
function profilePage(kernel: KernelClient, cursor: string | null) {
  return kernel.call("profiles.list", { limit: 100, cursor });
}

function kernelDown(): ApiError {
  return {
    status: 503,
    type: "server_error",
    code: "service_unavailable",
    message: "the kernel is not reachable",
  };
}

function send(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(body);
}

function reply(response: ServerResponse, error: ApiError, request: IncomingMessage): void {
  if (error.status === 413) {
    response.writeHead(error.status, { "content-type": "application/json", connection: "close" });
    response.end(errorBody(error), () => request.socket.destroy());
    return;
  }
  response.writeHead(error.status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(errorBody(error));
}
