/**
 * The local web server (plan Appendix C). It listens on 127.0.0.1 and nowhere else, looks at every request before anything reads it, and
 * gives no permission of its own: whatever a session asks for goes to the kernel, which decides.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { Commands } from "./commands.ts";
import { type ApiError, apiErrorOf, notFound } from "./errors.ts";
import { type Address, addressOf, check } from "./guard.ts";
import { fileFor, HEADERS, type Page } from "./page.ts";
import type { Ports } from "./ports.ts";
import { approvalRoutes } from "./routes/approvals.ts";
import { authRoutes } from "./routes/auth.ts";
import { deviceRoutes } from "./routes/devices.ts";
import { evolveRoutes } from "./routes/evolve.ts";
import { fileRoutes } from "./routes/files.ts";
import { runRoutes } from "./routes/runs.ts";
import { sessionRoutes } from "./routes/sessions.ts";
import { snapshotRoutes } from "./routes/snapshots.ts";
import { surfaceRoutes } from "./routes/surfaces.ts";
import { systemRoutes } from "./routes/system.ts";
import { type App, checkCoverage, refuse, type Server, unavailable } from "./routes/web.ts";
import { type Grant, KernelLine, Sessions } from "./sessions.ts";
import type { FollowRequest } from "./stream/follow.ts";
import { Places } from "./stream/places.ts";
import { serveSockets } from "./stream/socket.ts";
import { missingOf, TABLE } from "./table.ts";
import { API_VERSION, DEFAULT_PORT } from "./wire.ts";

/** Loopback only (plan Appendix C "Default Bind"). There is no setting for another one. */
const HOST = "127.0.0.1";
const SWEEP_MS = 5_000;
const MOST_CONNECTIONS = 256;

export interface WebOptions {
  readonly ports: Ports;
  readonly page: Page;
  /** 0: a free one that the system chooses. */
  readonly port?: number;
  readonly onSignIn?: () => void;
  readonly now?: () => number;
  /** Tests make these small. */
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
}

export interface WebServer {
  /** `http://127.0.0.1:7420` */
  readonly origin: string;
  /** A new code for signing in once. The one before it is worth nothing any more. */
  code(grant: Grant): string;
  /** Open streams, for tests and for the terminal. */
  readonly streams: number;
  close(): Promise<void>;
}

export async function startWeb(options: WebOptions): Promise<WebServer> {
  const { ports, page, now = Date.now, onSignIn = () => undefined, follow, aliveMs } = options;
  const sessions = new Sessions({ openKernel: ports.openKernel, now });
  const places = new Places();
  const system = ports.openSystem === undefined ? null : new KernelLine(ports.openSystem);
  let address: Address = addressOf(0);
  const app = appOf(
    {
      ports,
      system,
      sessions,
      commands: new Commands(),
      places,
      cookie: () => `session_${address.host.split(":")[1]}`,
      now,
      onSignIn,
      registered: new Set(),
      ...(follow === undefined ? {} : { follow }),
      ...(aliveMs === undefined ? {} : { aliveMs }),
    },
    page,
  );
  const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((request, response) => {
    try {
      check(request, address, false);
    } catch (error) {
      refuseEarly(request, response, apiErrorOf(error));
      return;
    }
    void listener(request, response);
  });
  server.maxConnections = MOST_CONNECTIONS;
  const sockets = serveSockets(server, {
    sessions,
    places,
    address: () => address,
    ...(follow === undefined ? {} : { follow }),
    ...(aliveMs === undefined ? {} : { aliveMs }),
  });
  const sweeping = setInterval(() => sessions.sweep(), SWEEP_MS);
  sweeping.unref();
  const close = async () => {
    clearInterval(sweeping);
    sessions.close();
    system?.close();
    sockets.close();
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    await closed;
  };
  try {
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen({ host: HOST, port: options.port ?? DEFAULT_PORT, exclusive: true }, done);
    });
  } catch (error) {
    clearInterval(sweeping);
    throw error;
  }
  address = addressOf((server.address() as AddressInfo).port);
  return {
    origin: address.origin,
    code: (grant) => sessions.code(grant),
    get streams() {
      return places.count;
    },
    close,
  };
}

function appOf(server: Server, page: Page): App {
  const app: App = new Hono({ strict: true });
  app.use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(HEADERS)) c.res.headers.set(name, value);
    if (c.req.path.startsWith("/api/")) c.res.headers.set("Cache-Control", "no-store");
  });
  // A static path that answers unavailable comes before every route with a name in it, because the first route that fits answers.
  for (const entry of TABLE)
    if (entry.missing !== null && !entry.path.includes(":"))
      unavailable(app, server, entry, entry.missing);
  authRoutes(app, server);
  runRoutes(app, server);
  evolveRoutes(app, server);
  surfaceRoutes(app, server);
  deviceRoutes(app, server);
  sessionRoutes(app, server);
  snapshotRoutes(app, server);
  approvalRoutes(app, server);
  fileRoutes(app, server);
  systemRoutes(app, server);
  // Every other row of the table answers with its reason, and never with an empty success.
  // A static path has to come before a path with a name in it, because the first route that fits answers.
  for (const entry of [...TABLE].sort((a, b) => paramsOf(a.path) - paramsOf(b.path))) {
    const because = missingOf(entry, server.ports);
    if (because !== null && !server.registered.has(`${entry.method} ${entry.path}`))
      unavailable(app, server, entry, because);
  }
  checkCoverage(server);
  app.all("/api/*", () => {
    throw notFound();
  });
  app.get("*", (c) => {
    const file = fileFor(page, c.req.path);
    if (file === null) return c.text("There is no such page here.", 404);
    if (c.req.header("if-none-match") === file.etag) return c.body(null, 304);
    return c.body(new Uint8Array(file.bytes), 200, {
      "Content-Type": file.type,
      ETag: file.etag,
      "Cache-Control": file.isFixed ? "public, max-age=31536000, immutable" : "no-cache",
    });
  });
  app.onError((error, c) => refuse(c, error));
  app.notFound((c) => refuse(c, notFound()));
  return app;
}

const paramsOf = (path: string): number =>
  path.split("/").filter((part) => part.startsWith(":")).length;

/** Before the rest of the server knows of the request. The connection is closed, because nothing good follows on it. */
function refuseEarly(request: IncomingMessage, response: ServerResponse, error: ApiError): void {
  const { code, message, retry, status } = error;
  request.resume();
  const body = JSON.stringify({ v: API_VERSION, ok: false, error: { code, message, retry } });
  response.writeHead(status, {
    ...HEADERS,
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    Connection: "close",
  });
  response.end(body);
}
