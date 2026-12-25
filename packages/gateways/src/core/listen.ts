/**
 * A door on this computer: one port on 127.0.0.1 and on ::1, and nowhere else. The names that programs use for "this computer" lead to
 * either of the two, so both have to be ours: on a free one another program could listen and get what is meant for us.
 *
 * No request can end the program. What goes wrong in one is noted, answered with 500, and the next one is served.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { GatewayError } from "./errors.ts";

export interface Trouble {
  readonly what: "request_failed" | "not_ready" | "event_failed" | "no_job" | "run_failed";
  readonly code: string;
  readonly detail: string;
}

export interface ListenOptions {
  /** The ports to try, one after the other. 0 is a free one that the system chooses. */
  readonly ports: readonly number[];
  /** A request that has not come whole in this time is ended with 408. */
  readonly timeLimitMs: number;
  readonly serve: (
    request: IncomingMessage,
    response: ServerResponse,
    port: number,
  ) => Promise<void>;
  /** Answers a request in which something of ours went wrong. */
  readonly fail: (response: ServerResponse) => void;
  readonly note: (trouble: Trouble) => void;
}

export interface Door {
  readonly port: number;
  /** `http://127.0.0.1:PORT` */
  readonly url: string;
  readonly urls: readonly string[];
  close(): Promise<void>;
}

const HOSTS = ["127.0.0.1", "::1"] as const;
const MOST_CONNECTIONS = 128;
const ANY_PORT = Array.from({ length: 20 }, () => 0);

/** The port that the owner named and no other, or any free one. The system gives one that is free on the first address, and on the second
 * it can be taken, so then a new one is tried. */
export const portsFor = (port: number | undefined): readonly number[] =>
  port === undefined || port === 0 ? ANY_PORT : [port];

export async function openDoor(options: ListenOptions): Promise<Door> {
  let last: unknown = new GatewayError("ERR_PORT", "there is no port to try");
  for (const wanted of options.ports) {
    let first: Server | undefined;
    try {
      first = await listen(options, HOSTS[0], wanted);
      const { port } = first.address() as AddressInfo;
      return doorOf([first, await listen(options, HOSTS[1], port)], port);
    } catch (error) {
      if (first !== undefined) await closed(first);
      if (!(error instanceof GatewayError)) throw error;
      last = error;
    }
  }
  throw last;
}

function asPortError(error: Error, port: number): Error {
  const code = "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE")
    return new GatewayError("ERR_PORT", `another program uses port ${port} on this computer`);
  if (code === "EACCES")
    return new GatewayError(
      "ERR_PORT",
      `port ${port} belongs to the system; choose one above 1023`,
    );
  return error;
}

function listen(options: ListenOptions, host: string, port: number): Promise<Server> {
  const { timeLimitMs } = options;
  const server = createServer(
    {
      requestTimeout: timeLimitMs,
      headersTimeout: timeLimitMs,
      keepAliveTimeout: 1_000,
      // Node looks for requests that are too slow only so often, and by itself every 30 seconds.
      connectionsCheckingInterval: Math.min(1_000, Math.ceil(timeLimitMs / 4)),
    },
    (request, response) => {
      // intentionally ignored: a connection that breaks in the middle is over, and that is no error of ours
      request.on("error", () => undefined);
      response.on("error", () => undefined);
      const { port } = request.socket.address() as AddressInfo;
      options.serve(request, response, port).catch((error: unknown) => {
        failed(options, response, error);
      });
    },
  );
  server.maxConnections = MOST_CONNECTIONS;
  return new Promise((done, fail) => {
    server.once("error", (error) => fail(asPortError(error, port)));
    server.listen({ host, port, exclusive: true, ipv6Only: host === "::1" }, () => done(server));
  });
}

function failed(options: ListenOptions, response: ServerResponse, error: unknown): void {
  const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_INTERNAL";
  const detail = error instanceof Error ? error.message : String(error);
  options.note({ what: "request_failed", code, detail });
  // An answer that has begun cannot say 500 any more. Its connection is ended, so that nobody takes the half for the whole.
  if (response.headersSent) response.destroy();
  else options.fail(response);
}

const closed = (server: Server): Promise<void> =>
  new Promise((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });

function doorOf(servers: readonly Server[], port: number): Door {
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    urls: [`http://127.0.0.1:${port}`, `http://[::1]:${port}`],
    close: async () => {
      await Promise.all(servers.map(closed));
    },
  };
}

/** All values of a header, as they came. Node puts some headers together that came twice, and drops others. */
export function valuesOf(request: IncomingMessage, name: string): string[] {
  const found: string[] = [];
  for (let at = 0; at + 1 < request.rawHeaders.length; at += 2)
    if ((request.rawHeaders[at] ?? "").toLowerCase() === name)
      found.push(request.rawHeaders[at + 1] ?? "");
  return found;
}

/** The one value of a header. Two of them mean that two programs could read two different things. */
export function headerOf(request: IncomingMessage, name: string): string | undefined {
  const values = valuesOf(request, name);
  if (values.length > 1)
    throw new GatewayError("ERR_HEADER_TWICE", `there is more than one ${name}`);
  return values[0];
}

const JSON_TYPE = /^application\/json(?:\s*;\s*charset="?utf-8"?)?$/i;

export function checkJsonType(request: IncomingMessage): void {
  if (!JSON_TYPE.test(headerOf(request, "content-type") ?? ""))
    throw new GatewayError("ERR_CONTENT_TYPE", "the body has to be application/json");
  if (valuesOf(request, "content-encoding").length > 0)
    throw new GatewayError("ERR_CONTENT_TYPE", "a packed body is not taken");
}

/** Answers with JSON. After a refusal the rest of the body is not read, so the connection is not used again. */
export function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  const text = JSON.stringify(body);
  // What still comes of the request is thrown away. A connection that is closed on it would take the answer with it.
  if (status >= 400) response.req.resume();
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...(status >= 400 ? { connection: "close" } : {}),
    ...headers,
  });
  response.end(text);
}
