/**
 * The local web server (plan Appendix C). It listens on 127.0.0.1 and nowhere else, looks at every request before anything reads it, and
 * gives no permission of its own: whatever a session asks for goes to the kernel, which decides.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { Cleaner } from "./clean.ts";
import { Commands } from "./commands.ts";
import { type ApiError, apiErrorOf, notFound } from "./errors.ts";
import { type Address, addressOf, check, httpsAddressOf } from "./guard.ts";
import { InTurn } from "./in-turn.ts";
import { Limits } from "./limits.ts";
import { Metrics } from "./metrics.ts";
import { FRAME_HEADERS, fileFor, HEADERS, isPhonePath, type Page, PHONE_HEADERS } from "./page.ts";
import { lookingAtDevices } from "./paired.ts";
import { Pairings } from "./pairing.ts";
import type { Ports } from "./ports.ts";
import { PREVIEW_PATH, Previews } from "./preview/previews.ts";
import { approvalRoutes } from "./routes/approvals.ts";
import { authRoutes } from "./routes/auth.ts";
import { channelRoutes } from "./routes/channels.ts";
import { cronRoutes } from "./routes/cron.ts";
import { deviceRoutes } from "./routes/devices.ts";
import { evolveRoutes } from "./routes/evolve.ts";
import { fileRoutes } from "./routes/files.ts";
import { firstRoutes } from "./routes/first.ts";
import { phoneRoutes } from "./routes/phone.ts";
import { pictureRoutes } from "./routes/pictures.ts";
import { previewRoutes } from "./routes/previews.ts";
import { providerRoutes } from "./routes/providers.ts";
import { runRoutes } from "./routes/runs.ts";
import { sessionRoutes } from "./routes/sessions.ts";
import { setupRoutes } from "./routes/setup.ts";
import { snapshotRoutes } from "./routes/snapshots.ts";
import { surfaceRoutes } from "./routes/surfaces.ts";
import { systemRoutes } from "./routes/system.ts";
import { takeBackRoutes } from "./routes/take-back.ts";
import {
  type App,
  checkCoverage,
  refuse,
  type Server,
  servedHere,
  unavailable,
} from "./routes/web.ts";
import { type Grant, KernelLine, Sessions } from "./sessions.ts";
import type { FollowRequest } from "./stream/follow.ts";
import { Places } from "./stream/places.ts";
import { serveSockets } from "./stream/socket.ts";
import { missingOf, rowOf, TABLE } from "./table.ts";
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
  /** The home-network listener, for a paired device. Without it the server has the local listener only. */
  readonly home?: HomeOptions;
  readonly onSignIn?: () => void;
  readonly now?: () => number;
  /** Tests make these small. */
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
}

/** The home-network listener. Its address is one private address of this computer (`home-address.ts`); tests give 127.0.0.1. */
export interface HomeOptions {
  readonly address: string;
  /** 0: a free one that the system chooses. */
  readonly port: number;
  /** The certificate and its key, as PEM text. The server makes no authority of its own: the person gives both. */
  readonly cert: string;
  readonly key: string;
}

export interface WebServer {
  /** `http://127.0.0.1:7420` */
  readonly origin: string;
  /** `https://192.168.1.20:7421` when the home-network listener is open, or null. */
  readonly homeOrigin: string | null;
  /** A new code for signing in once. The one before it is worth nothing any more. */
  code(grant: Grant): string;
  /** Open streams, for tests and for the terminal. */
  readonly streams: number;
  close(): Promise<void>;
}

export async function startWeb(options: WebOptions): Promise<WebServer> {
  const {
    ports,
    page,
    now = Date.now,
    onSignIn = () => undefined,
    follow,
    aliveMs,
    home,
  } = options;
  const sessions = new Sessions({
    openKernel: ports.openKernel,
    ...(ports.openDevice === undefined ? {} : { openDevice: ports.openDevice }),
    now,
  });
  const places = new Places();
  const system = ports.openSystem === undefined ? null : new KernelLine(ports.openSystem);
  const cleaner = new Cleaner(system);
  const pairings = new Pairings(now);
  const limits = new Limits(now);
  const metrics = new Metrics();
  const shared = {
    ports: { ...ports, hasHome: home !== undefined },
    system,
    cleaner,
    sessions,
    commands: new Commands(),
    awayTurns: new InTurn(),
    places,
    now,
    onSignIn,
    pairings,
    limits,
    metrics,
    ...(follow === undefined ? {} : { follow }),
    ...(aliveMs === undefined ? {} : { aliveMs }),
  };
  let address: Address = addressOf(0);
  let homeOrigin: string | null = null;
  let homeAddress: Address = addressOf(0);
  // Known once that listener is open, and the pairing page says it to the owner only.
  const homeOriginNow = () => homeOrigin;
  const app = appOf(
    {
      ...shared,
      homeOrigin: homeOriginNow,
      cookie: () => `session_${address.host.split(":")[1]}`,
      home: false,
      secure: false,
      registered: new Set(),
    },
    page,
  );
  const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((request, response) => {
    try {
      check(request, address, false);
    } catch (error) {
      refuseEarly(request, response, apiErrorOf(error), metrics);
      return;
    }
    void listener(request, response);
  });
  server.maxConnections = MOST_CONNECTIONS;
  const sockets = serveSockets(server, {
    sessions,
    kind: "local",
    places,
    cleaner,
    address: () => address,
    ...(follow === undefined ? {} : { follow }),
    ...(aliveMs === undefined ? {} : { aliveMs }),
  });
  // The home-network listener: HTTPS, one address of the house, and the mobile routes only (plan Appendix C "Home network").
  let homeServer: HttpsServer | null = null;
  let homeSockets: { close(): void } | null = null;
  if (home !== undefined) {
    const homeApp = appOf(
      {
        ...shared,
        homeOrigin: homeOriginNow,
        cookie: () => `session_${homeAddress.host.split(":")[1]}`,
        home: true,
        secure: true,
        registered: new Set(),
      },
      page,
    );
    const homeListener = getRequestListener(homeApp.fetch, { overrideGlobalObjects: false });
    homeServer = createHttpsServer({ cert: home.cert, key: home.key }, (request, response) => {
      try {
        check(request, homeAddress, false);
      } catch (error) {
        refuseEarly(request, response, apiErrorOf(error), metrics);
        return;
      }
      void homeListener(request, response);
    });
    homeServer.maxConnections = MOST_CONNECTIONS;
    homeSockets = serveSockets(homeServer, {
      sessions,
      kind: "device",
      places,
      cleaner,
      address: () => homeAddress,
      ...(follow === undefined ? {} : { follow }),
      ...(aliveMs === undefined ? {} : { aliveMs }),
    });
  }
  const look = lookingAtDevices(sessions);
  const sweeping = setInterval(() => {
    sessions.sweep();
    void look();
  }, SWEEP_MS);
  sweeping.unref();
  const close = async () => {
    clearInterval(sweeping);
    sessions.close();
    pairings.close();
    system?.close();
    sockets.close();
    homeSockets?.close();
    const closed = [server, homeServer].map(
      (one) =>
        new Promise<void>((done) => {
          if (one === null) return done();
          one.close(() => done());
          one.closeAllConnections();
        }),
    );
    await Promise.all(closed);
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
  if (home !== undefined && homeServer !== null) {
    try {
      await new Promise<void>((done, fail) => {
        homeServer?.once("error", fail);
        homeServer?.listen({ host: home.address, port: home.port, exclusive: true }, done);
      });
    } catch (error) {
      await close();
      throw error;
    }
    homeAddress = httpsAddressOf(home.address, (homeServer.address() as AddressInfo).port);
    homeOrigin = homeAddress.origin;
  }
  return {
    origin: address.origin,
    homeOrigin,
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
    c.set("cleaner", server.cleaner);
    await next();
    // The group of the row, never the path: a path can carry the ID of a run or of a file.
    server.metrics.request(rowOf(c.req.method, c.req.path)?.group ?? "other", c.res.status);
    const isPreview = c.req.path.startsWith(PREVIEW_PATH) && c.res.ok;
    const headers = isPreview ? FRAME_HEADERS : isPhonePath(c.req.path) ? PHONE_HEADERS : HEADERS;
    for (const [name, value] of Object.entries(headers)) c.res.headers.set(name, value);
    if (c.req.path.startsWith("/api/")) c.res.headers.set("Cache-Control", "no-store");
  });
  // A static path that answers unavailable comes before every route with a name in it, because the first route that fits answers.
  for (const entry of TABLE)
    if (entry.missing !== null && !entry.path.includes(":"))
      unavailable(app, server, entry, entry.missing);
  // A static path that this listener does not serve is not found here, before a route with a name in it takes it: the home listener
  // must not hand `/api/v1/sessions/search` to the row of `/api/v1/sessions/:id` with `search` as its ID.
  for (const entry of TABLE)
    if (!servedHere(server, entry) && !entry.path.includes(":"))
      app.on(entry.method, entry.path, () => {
        throw notFound();
      });
  authRoutes(app, server);
  runRoutes(app, server);
  evolveRoutes(app, server);
  takeBackRoutes(app, server);
  setupRoutes(app, server);
  firstRoutes(app, server);
  surfaceRoutes(app, server);
  deviceRoutes(app, server);
  sessionRoutes(app, server);
  snapshotRoutes(app, server);
  approvalRoutes(app, server);
  fileRoutes(app, server);
  previewRoutes(app, server, page, new Previews(server.now));
  systemRoutes(app, server);
  cronRoutes(app, server);
  phoneRoutes(app, server);
  pictureRoutes(app, server);
  channelRoutes(app, server);
  providerRoutes(app, server);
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
  // This computer serves the whole page. The home-network listener serves the phone's page and its files, and nothing else.
  app.get("*", (c) => {
    const isElsewhere = server.home && !isPhonePath(c.req.path);
    const file = isElsewhere ? null : fileFor(page, c.req.path);
    if (file === null) return noPage(c, server.home ? "/m/" : "/");
    if (c.req.header("if-none-match") === file.etag) return c.body(null, 304);
    return c.body(new Uint8Array(file.bytes), 200, {
      "Content-Type": file.type,
      ETag: file.etag,
      "Cache-Control": file.isFixed ? "public, max-age=31536000, immutable" : "no-cache",
    });
  });
  app.onError((error, c) => {
    server.metrics.refused(apiErrorOf(error).code);
    return refuse(c, error);
  });
  app.notFound((c) => refuse(c, notFound()));
  return app;
}

/** What a person sees at an address that is no page. The page of the program is not here, so the browser says in which language. */
function noPage(c: Context, start: string): Response {
  if (!(c.req.header("accept") ?? "").includes("text/html"))
    return c.text("There is no such page here.", 404);
  const isGreek = /^\s*el\b/i.test(c.req.header("accept-language") ?? "");
  const [language, said, back] = isGreek
    ? ["el", "Εδώ δεν υπάρχει τέτοια σελίδα.", "Πήγαινε στην αρχή"]
    : ["en", "There is no such page here.", "Go to the start"];
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${said}</title>`;
  return c.html(
    `<!doctype html><html lang="${language}"><head>${head}</head><body><h1>${said}</h1><p><a href="${start}">${back}</a></p></body></html>`,
    404,
  );
}

const paramsOf = (path: string): number =>
  path.split("/").filter((part) => part.startsWith(":")).length;

/** Before the rest of the server knows of the request. The connection is closed, because nothing good follows on it. */
function refuseEarly(
  request: IncomingMessage,
  response: ServerResponse,
  error: ApiError,
  metrics: Metrics,
): void {
  const { code, message, retry, status } = error;
  metrics.refused(code);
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
