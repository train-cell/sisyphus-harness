/**
 * Hostile requests against the real server and the real kernel (plan Appendix C, "Request validation" and "Session policy"). Each
 * one is refused with the status and the code that are named in its case, and none of them reaches a handler that changes anything:
 * the run of the kernel is the same afterwards, and no run has begun. The begin port stands in for the terminal, which asks the person
 * for the goal and lives outside this server; it only records what it is asked.
 */
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ports } from "../src/ports.ts";
import type { WebServer } from "../src/server.ts";
import { type Begun, type RunView, STREAM_PATH } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { type Answer, Browser, dataOf, portOf, raw, send } from "./support/web.ts";

interface World {
  readonly server: WebServer;
  readonly port: number;
  readonly origin: string;
  readonly browser: Browser;
  readonly other: Browser;
}

interface Case {
  readonly name: string;
  readonly ask: (world: World) => Promise<Answer>;
  readonly status: number;
  /** The code of the answer, or null where the answer is a bare upgrade refusal or a page that is not JSON. */
  readonly code: string | null;
}

const RUN = "run-hostile";
const BEGIN = { command_id: "hostile-begin", goal: "Διάβασε το αρχείο", mode: "ask" };
const WS_KEY = Buffer.alloc(16).toString("base64");

const codeIn = (answer: Answer): string | null => {
  // A refusal of the connection itself is text that is not an envelope; a broken envelope fails the parse below, out loud.
  if (!answer.text.startsWith("{")) return null;
  const envelope = JSON.parse(answer.text) as { ok: boolean; error?: { code: string } };
  return envelope.ok ? "ok" : (envelope.error?.code ?? null);
};

/** The lines of a WebSocket handshake that a browser would send, with what the case adds. */
const handshake = (port: number, target: string, extra: readonly string[]): string[] => [
  `GET ${target} HTTP/1.1`,
  `Host: 127.0.0.1:${port}`,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  `Sec-WebSocket-Key: ${WS_KEY}`,
  ...extra,
];

const keyOf = (cookie: string): string => cookie.split("=")[1] ?? "";
const renamed = (cookie: string, port: number): string =>
  cookie.replace(/^session_\d+/, `session_${port}`);

const change =
  (method: string, path: string, body?: unknown, headers = {}) =>
  (w: World) =>
    w.browser.change(method, path, body, headers);
const post = (w: World, headers: Record<string, string | undefined> = {}) =>
  w.browser.change("POST", "/runs", BEGIN, headers);

const CASES: readonly Case[] = [
  // The host: only the exact address of this server counts.
  {
    name: "another name for this computer",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: "evil.example" }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "the name localhost instead of the address",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: `localhost:${w.port}` }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "the address without its port",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: "127.0.0.1" }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "the same address on another port",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: `127.0.0.1:${w.port + 1}` }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "the IPv6 address of the same computer",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: `[::1]:${w.port}` }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "the address with a dot at its end",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { host: `127.0.0.1:${w.port}.` }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "two names in one host header",
    ask: (w) =>
      send(w.server, "GET", "/api/v1/health", { host: `127.0.0.1:${w.port}, evil.example` }),
    status: 421,
    code: "ERR_HOST",
  },
  {
    name: "two host headers",
    ask: (w) =>
      raw(w.server, [
        "GET /api/v1/health HTTP/1.1",
        `Host: 127.0.0.1:${w.port}`,
        `Host: 127.0.0.1:${w.port}`,
        "",
      ]),
    status: 400,
    code: "ERR_HEADER",
  },
  {
    name: "no host header at all",
    // Node refuses an HTTP/1.1 request without a host before the guard sees it: a bare refusal.
    ask: (w) => raw(w.server, ["GET /api/v1/health HTTP/1.1", ""]),
    status: 400,
    code: null,
  },
  // The target: one stroke, and no address written in it.
  {
    name: "an address written in full, as a proxy writes it",
    ask: (w) =>
      raw(w.server, [
        "GET http://evil.example/api/v1/health HTTP/1.1",
        `Host: 127.0.0.1:${w.port}`,
        "",
      ]),
    status: 400,
    code: "ERR_TARGET",
  },
  {
    name: "a target that begins with two strokes",
    ask: (w) =>
      raw(w.server, ["GET //evil.example/api/v1/health HTTP/1.1", `Host: 127.0.0.1:${w.port}`, ""]),
    status: 400,
    code: "ERR_TARGET",
  },
  {
    name: "a backslash in the path",
    ask: (w) => raw(w.server, ["GET /api\\v1/health HTTP/1.1", `Host: 127.0.0.1:${w.port}`, ""]),
    status: 400,
    code: "ERR_TARGET",
  },
  {
    name: "HTTP/1.0",
    ask: (w) => raw(w.server, ["GET /api/v1/health HTTP/1.0", `Host: 127.0.0.1:${w.port}`, ""]),
    status: 400,
    code: "ERR_HEADER",
  },
  // The page: a change needs the origin of this page, and reads need one that is not another site's.
  {
    name: "a change from another page",
    ask: (w) => post(w, { origin: "http://evil.example" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a change whose origin is null",
    ask: (w) => post(w, { origin: "null" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "the same page with the scheme https",
    ask: (w) => post(w, { origin: `https://127.0.0.1:${w.port}` }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "the same page under the name localhost",
    ask: (w) => post(w, { origin: `http://localhost:${w.port}` }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "the address of this computer on another port",
    ask: (w) => post(w, { origin: `http://127.0.0.1:${w.port + 1}` }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "the origin with a slash at its end",
    ask: (w) => post(w, { origin: `${w.origin}/` }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a change with no origin",
    ask: (w) => post(w, { origin: undefined }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a read from another page",
    ask: (w) => w.browser.get("/capabilities", { origin: "http://evil.example" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a read that the browser says is cross-site",
    ask: (w) => w.browser.get("/capabilities", { "sec-fetch-site": "cross-site" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a read that the browser says is from a sibling site",
    ask: (w) => w.browser.get("/capabilities", { "sec-fetch-site": "same-site" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a change that the browser says is cross-site",
    ask: (w) => post(w, { "sec-fetch-site": "cross-site" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
  {
    name: "a stream from another page",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, STREAM_PATH, [
          "Origin: http://evil.example",
          "Sec-WebSocket-Protocol: stream.v1",
        ]),
      ),
    status: 403,
    code: null,
  },
  {
    name: "a stream with no origin",
    ask: (w) =>
      raw(w.server, handshake(w.port, STREAM_PATH, ["Sec-WebSocket-Protocol: stream.v1"])),
    status: 403,
    code: null,
  },
  {
    name: "a sign-in from another page",
    ask: (w) =>
      send(
        w.server,
        "POST",
        "/api/v1/auth/session",
        { origin: "http://evil.example", "content-type": "application/json" },
        JSON.stringify({ code: "ABCD-EFGH" }),
      ),
    status: 403,
    code: "ERR_ORIGIN",
  },
  // A proxy or a tunnel: the address that the server sees is not the one that the person typed.
  {
    name: "an X-Forwarded-For header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { "x-forwarded-for": "10.0.0.1" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "an X-Forwarded-Host header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { "x-forwarded-host": "evil.example" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "an X-Forwarded-Proto header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { "x-forwarded-proto": "https" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "a Forwarded header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { forwarded: "for=10.0.0.1" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "a Via header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { via: "1.1 proxy" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "an X-Real-IP header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { "x-real-ip": "10.0.0.1" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  {
    name: "a CF-Connecting-IP header",
    ask: (w) => send(w.server, "GET", "/api/v1/health", { "cf-connecting-ip": "10.0.0.1" }),
    status: 403,
    code: "ERR_FORWARDED",
  },
  // The method: only the methods that the page uses.
  {
    name: "TRACE",
    ask: (w) => raw(w.server, ["TRACE /api/v1/health HTTP/1.1", `Host: 127.0.0.1:${w.port}`, ""]),
    status: 403,
    code: "ERR_METHOD",
  },
  {
    name: "OPTIONS, as a preflight from another page",
    ask: (w) => w.browser.change("OPTIONS", "/runs", BEGIN, { origin: "http://evil.example" }),
    status: 403,
    code: "ERR_METHOD",
  },
  {
    name: "PATCH on the cancel of a run",
    ask: change("PATCH", `/runs/${RUN}/cancel`, {
      command_id: "hostile-patch",
      expected_revision: 1,
    }),
    status: 403,
    code: "ERR_METHOD",
  },
  // The address: a path that climbs out of the page, and the stream without its upgrade.
  {
    name: "a path that climbs out of the page",
    ask: (w) =>
      raw(w.server, ["GET /%2e%2e/%2e%2e/etc/passwd HTTP/1.1", `Host: 127.0.0.1:${w.port}`, ""]),
    status: 400,
    code: null,
  },
  {
    name: "a route that does not exist",
    ask: (w) => w.browser.get("/nothing-here"),
    status: 404,
    code: "ERR_NOT_FOUND",
  },
  {
    name: "the stream address without its upgrade",
    ask: (w) => send(w.server, "GET", STREAM_PATH, { origin: w.origin }),
    status: 426,
    code: "ERR_UPGRADE",
  },
  {
    name: "an upgrade to another address",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, "/ws/v1/other", [
          `Origin: ${w.origin}`,
          "Sec-WebSocket-Protocol: stream.v1",
        ]),
      ),
    status: 400,
    code: null,
  },
  // Who gets in: a session from this browser, with its own key, under its own port, and in its own header.
  {
    name: "a read with no cookie",
    ask: (w) => send(w.server, "GET", `/api/v1/runs/${RUN}`, { origin: w.origin }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "a read with a key that is wrong",
    ask: (w) =>
      send(w.server, "GET", `/api/v1/runs/${RUN}`, {
        cookie: `session_${w.port}=${"A".repeat(43)}`,
        origin: w.origin,
      }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "this browser's cookie under another port's name",
    ask: (w) =>
      send(w.server, "GET", `/api/v1/runs/${RUN}`, {
        cookie: renamed(w.browser.cookie, w.port + 1),
        origin: w.origin,
      }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "the key in an Authorization header",
    ask: (w) =>
      send(w.server, "GET", `/api/v1/runs/${RUN}`, {
        authorization: `Bearer ${keyOf(w.browser.cookie)}`,
        origin: w.origin,
      }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "the key in the address",
    ask: (w) =>
      send(w.server, "GET", `/api/v1/capabilities?session=${keyOf(w.browser.cookie)}`, {
        origin: w.origin,
      }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "a sign-out with no cookie",
    ask: (w) => send(w.server, "DELETE", "/api/v1/auth/session", { origin: w.origin }),
    status: 401,
    code: "ERR_SESSION",
  },
  {
    name: "a ticket with no cookie",
    ask: (w) =>
      send(
        w.server,
        "POST",
        "/api/v1/auth/ws-ticket",
        { origin: w.origin, "content-type": "application/json" },
        "{}",
      ),
    status: 401,
    code: "ERR_SESSION",
  },
  // The token of the page: every change, from a signed-in browser, needs its own token in its own header.
  {
    name: "a change with no token",
    ask: (w) => post(w, { "x-csrf-token": undefined }),
    status: 403,
    code: "ERR_CSRF",
  },
  {
    name: "a change with a token that is wrong",
    ask: (w) => post(w, { "x-csrf-token": "A".repeat(43) }),
    status: 403,
    code: "ERR_CSRF",
  },
  {
    name: "the token of another signed-in session",
    ask: (w) => post(w, { "x-csrf-token": w.other.csrf }),
    status: 403,
    code: "ERR_CSRF",
  },
  {
    name: "the token in the address instead of the header",
    ask: (w) =>
      w.browser.change("POST", `/runs?x-csrf-token=${w.browser.csrf}`, BEGIN, {
        "x-csrf-token": undefined,
      }),
    status: 403,
    code: "ERR_CSRF",
  },
  {
    name: "the token in the body instead of the header",
    ask: (w) =>
      w.browser.change(
        "POST",
        "/runs",
        { ...BEGIN, csrf_token: w.browser.csrf },
        { "x-csrf-token": undefined },
      ),
    status: 403,
    code: "ERR_CSRF",
  },
  // The body: only strict JSON, with the fields of the route, and of a size that the route takes.
  {
    name: "a body that is text, not JSON by type",
    ask: (w) => w.browser.change("POST", "/runs", BEGIN, { "content-type": "text/plain" }),
    status: 415,
    code: "ERR_CONTENT_TYPE",
  },
  {
    name: "a form that another page sends",
    ask: (w) =>
      w.browser.change("POST", "/runs", BEGIN, {
        "content-type": "application/x-www-form-urlencoded",
      }),
    status: 415,
    code: "ERR_CONTENT_TYPE",
  },
  {
    name: "text that is not JSON",
    ask: (w) => send(w.server, "POST", "/api/v1/runs", shown(w), "{"),
    status: 400,
    code: "ERR_JSON_SYNTAX",
  },
  {
    name: "a JSON array instead of an object",
    ask: (w) => send(w.server, "POST", "/api/v1/runs", shown(w), "[1,2]"),
    status: 400,
    code: "ERR_INVALID_REQUEST",
  },
  {
    name: "a prototype key",
    ask: (w) =>
      send(
        w.server,
        "POST",
        "/api/v1/runs",
        shown(w),
        '{"__proto__":{"x":1},"command_id":"hostile-proto","goal":"x","mode":"ask"}',
      ),
    status: 400,
    code: "ERR_INVALID_REQUEST",
  },
  {
    name: "a body of two mebibytes",
    ask: (w) => oversized(w.server, shown(w), `{"goal":"${"a".repeat(2 << 20)}"}`),
    status: 413,
    code: "ERR_TOO_LARGE",
  },
  {
    name: "a field that the route does not know",
    ask: (w) => w.browser.change("POST", "/runs", { ...BEGIN, surprise: true }),
    status: 400,
    code: "ERR_INVALID_REQUEST",
  },
  {
    name: "a command ID that is too short",
    ask: (w) => w.browser.change("POST", "/runs", { ...BEGIN, command_id: "x" }),
    status: 400,
    code: "ERR_INVALID_REQUEST",
  },
  {
    name: "a goal that is a number",
    ask: (w) => w.browser.change("POST", "/runs", { ...BEGIN, goal: 7 }),
    status: 400,
    code: "ERR_INVALID_REQUEST",
  },
  // The ticket of a stream: once, for one session, and only in the subprotocol.
  {
    name: "a stream with no ticket and no cookie",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, STREAM_PATH, [
          `Origin: ${w.origin}`,
          "Sec-WebSocket-Protocol: stream.v1",
        ]),
      ),
    status: 401,
    code: null,
  },
  {
    name: "a stream with a cookie and no ticket",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, STREAM_PATH, [
          `Origin: ${w.origin}`,
          `Cookie: ${w.browser.cookie}`,
          "Sec-WebSocket-Protocol: stream.v1",
        ]),
      ),
    status: 401,
    code: null,
  },
  {
    name: "a stream with a ticket that is wrong",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, STREAM_PATH, [
          `Origin: ${w.origin}`,
          `Cookie: ${w.browser.cookie}`,
          "Sec-WebSocket-Protocol: stream.v1, ticket.wrong",
        ]),
      ),
    status: 401,
    code: null,
  },
  {
    name: "a stream with the ticket in the address",
    ask: (w) =>
      raw(
        w.server,
        handshake(w.port, `${STREAM_PATH}?ticket=abc`, [
          `Origin: ${w.origin}`,
          `Cookie: ${w.browser.cookie}`,
          "Sec-WebSocket-Protocol: stream.v1",
        ]),
      ),
    status: 400,
    code: null,
  },
  {
    name: "a ticket from another page",
    ask: (w) => w.browser.change("POST", "/auth/ws-ticket", {}, { origin: "http://evil.example" }),
    status: 403,
    code: "ERR_ORIGIN",
  },
];

const shown = (w: World): Record<string, string> => ({
  cookie: w.browser.cookie,
  "x-csrf-token": w.browser.csrf,
  origin: w.origin,
  "content-type": "application/json",
});

/** The view without the time at which it was read. */
const settled = (view: RunView): unknown =>
  JSON.parse(JSON.stringify(view, (key, value: unknown) => (key === "now" ? undefined : value)));

/**
 * A body that is larger than the server reads. The server answers and closes while the client is still writing, so a write can fail
 * after the answer: the bytes that came first are the answer, and a failed write is not an error of the test.
 */
function oversized(
  server: WebServer,
  headers: Record<string, string | undefined>,
  body: string,
): Promise<Answer> {
  const port = portOf(server);
  const lines = [
    "POST /api/v1/runs HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    ...Object.entries({ ...headers, "content-length": String(Buffer.byteLength(body)) })
      .filter((pair): pair is [string, string] => pair[1] !== undefined)
      .map(([name, value]) => `${name}: ${value}`),
    "",
    "",
  ];
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1");
    let text = "";
    socket.on("data", (piece) => {
      text += piece.toString("utf8");
    });
    socket.on("error", () => undefined);
    socket.once("close", () => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      done({
        status: Number((head.split("\r\n")[0] ?? "").split(" ")[1] ?? 0),
        headers: {},
        text: rest.join("\r\n\r\n"),
      });
    });
    socket.write(lines.join("\r\n"));
    socket.end(body);
  });
}

let lab: Lab;
let world: World;
let before: RunView;
const wishes: unknown[] = [];

beforeAll(async () => {
  lab = await Lab.open();
  // stands in: the terminal, which asks the person for the goal and lives outside this server.
  const begin: Ports["begin"] = async (wish) => {
    wishes.push(wish);
    return { run_id: "run-hostile-new", session_id: "session-hostile" } satisfies Begun;
  };
  await lab.run(RUN);
  const server = await lab.serve({
    ports: {
      ...lab.ports,
      begin,
      project: { id: "demo", name: "demo", branch: async () => "main" },
    },
  });
  const browser = await Browser.signIn(server);
  const other = await Browser.signIn(server);
  world = { server, port: portOf(server), origin: server.origin, browser, other };
  before = dataOf<RunView>(await browser.get(`/runs/${RUN}`));
});
afterAll(() => lab.close());

describe("a hostile request", () => {
  it("is refused by its own case, and the case list has at least forty of them", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CASES.map((item) => item.name)).size).toBe(CASES.length);
  });

  it.each(CASES.map((item) => [item.name, item] as const))("%s", async (_name, item) => {
    const answer = await item.ask(world);
    expect([item.name, answer.status]).toEqual([item.name, item.status]);
    if (item.code !== null) expect([item.name, codeIn(answer)]).toEqual([item.name, item.code]);
    expect(answer.text, item.name).not.toContain(RUN);
    expect(answer.text, item.name).not.toContain("root:");
  });
});

describe("the refusals change nothing", () => {
  it("leave the run of the kernel as it was, and begin no run", async () => {
    const now = dataOf<RunView>(await world.browser.get(`/runs/${RUN}`));
    expect(settled(now)).toEqual(settled(before));
    expect(wishes).toEqual([]);
  });

  it("does not let a signed-out session in again", async () => {
    const left = await world.other.change("DELETE", "/auth/session");
    expect(left.status).toBe(200);
    const after = await world.other.get(`/runs/${RUN}`);
    expect([after.status, codeIn(after)]).toEqual([401, "ERR_SESSION"]);
  });

  it("serves the same request from a clean browser, so the refusals above were the rules and not a broken route", async () => {
    const answer = await world.browser.post("/runs", { ...BEGIN, command_id: "hostile-control" });
    expect(answer.status).toBe(201);
    expect(dataOf<Begun>(answer).run_id).toBe("run-hostile-new");
    expect(wishes).toEqual([{ goal: BEGIN.goal, mode: "ask" }]);
  });
});
