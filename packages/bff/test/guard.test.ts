/** Who gets in at all: the exact address, the exact page, and nothing that came through a proxy (plan Appendix C). */
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  type Answer,
  Browser,
  closeServers,
  codeOf,
  portOf,
  raw,
  send,
  serve,
  signIn,
} from "./support/web.ts";

afterEach(closeServers);

const HEALTH = "/api/v1/health";

describe("the host of a request", () => {
  it("is the exact address of this server and no other name for it", async () => {
    const server = await serve();
    const port = portOf(server);
    expect((await send(server, "GET", HEALTH)).status).toBe(200);
    const others = [
      `localhost:${port}`,
      "127.0.0.1",
      `127.0.0.1:${port + 1}`,
      `127.0.0.1.:${port}`,
      `127.1:${port}`,
      `[::1]:${port}`,
      `0.0.0.0:${port}`,
      // A site that lets its own name point to this computer.
      `rebind.example:${port}`,
      `127.0.0.1:${port}.rebind.example`,
      `user@127.0.0.1:${port}`,
    ];
    for (const host of others) {
      for (const path of ["/", HEALTH, "/assets/page-1.js"]) {
        const answer = await send(server, "GET", path, { host });
        expect([host, answer.status, codeOf(answer)]).toEqual([host, 421, "ERR_HOST"]);
      }
    }
  });

  it("stands there exactly once, and the address of the request names no other one", async () => {
    const server = await serve();
    const host = `Host: 127.0.0.1:${portOf(server)}`;
    const get = (target: string, ...headers: string[]) =>
      raw(server, [`GET ${target} HTTP/1.1`, ...headers, "Connection: close"]);
    expect((await get(HEALTH, host)).status).toBe(200);
    expect((await get(HEALTH)).status).toBe(400);
    expect((await get(HEALTH, "Host:")).status).toBe(421);
    for (const twice of [
      [host, "Host: rebind.example"],
      ["Host: rebind.example", host],
      [host, host],
    ])
      expect((await get(HEALTH, ...twice)).status).toBe(400);
    expect(codeOf(await get(`http://rebind.example${HEALTH}`, host))).toBe("ERR_TARGET");
    expect(codeOf(await get(`//rebind.example${HEALTH}`, host))).toBe("ERR_TARGET");
    expect((await raw(server, [`GET ${HEALTH} HTTP/1.0`, host])).status).toBe(400);
  });
});

describe("the page that a request comes from", () => {
  const foreign = (port: number) => [
    "null",
    "",
    `http://localhost:${port}`,
    `https://127.0.0.1:${port}`,
    `http://127.0.0.1:${port + 1}`,
    "http://127.0.0.1",
    `http://127.0.0.1:${port}/`,
    `http://127.0.0.1:${port}.rebind.example`,
    "https://rebind.example",
  ];

  it("is this one for every change, and it has to be named", async () => {
    const server = await serve();
    const code = server.code({ projects: null });
    const tries = [undefined, ...foreign(portOf(server))];
    for (const origin of tries) {
      const answer = await signIn(server, code, { origin });
      expect([origin, answer.status, codeOf(answer)]).toEqual([origin, 403, "ERR_ORIGIN"]);
    }
    // None of them has used up the code or one of its tries.
    expect((await signIn(server, code)).status).toBe(201);
  });

  it("is this one for reading too, when the browser names it", async () => {
    const server = await serve();
    expect((await send(server, "GET", HEALTH, { origin: server.origin })).status).toBe(200);
    for (const origin of foreign(portOf(server)))
      expect(codeOf(await send(server, "GET", HEALTH, { origin }))).toBe("ERR_ORIGIN");
  });

  it("is believed when the browser says that it is another one", async () => {
    const server = await serve();
    const site = (value: string) => ({ "sec-fetch-site": value });
    for (const value of ["cross-site", "same-site", "anything"])
      expect(codeOf(await send(server, "GET", "/", site(value)))).toBe("ERR_ORIGIN");
    for (const value of ["same-origin", "none"])
      expect((await send(server, "GET", "/", site(value))).status).toBe(200);
    const code = server.code({ projects: null });
    expect(codeOf(await signIn(server, code, site("none")))).toBe("ERR_ORIGIN");
  });

  it("gets no answer that another page could read, and no leave to ask", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const asks = { origin: "https://rebind.example", "access-control-request-method": "POST" };
    const answers = [
      await send(server, "OPTIONS", "/api/v1/runs", asks),
      await browser.get("/auth/session", { origin: "https://rebind.example" }),
      await browser.get("/auth/session"),
    ];
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 200]);
    for (const { headers } of answers)
      expect(Object.keys(headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
  });
});

describe("a proxy or a tunnel", () => {
  it("is refused, because then the real address is another one", async () => {
    const server = await serve();
    for (const name of [
      "forwarded",
      "via",
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-real-ip",
      "cf-connecting-ip",
    ])
      expect(codeOf(await send(server, "GET", "/", { [name]: "x" }))).toBe("ERR_FORWARDED");
  });
});

describe("the handshake of a WebSocket", () => {
  const URL_PATH = "/ws/v1/stream";
  const shake = (
    server: Awaited<ReturnType<typeof serve>>,
    headers: Record<string, string>,
    protocols: string[],
    path = URL_PATH,
  ): Promise<number> =>
    new Promise((done) => {
      const socket = new WebSocket(`ws://127.0.0.1:${portOf(server)}${path}`, protocols, {
        headers,
      });
      socket.once("open", () => {
        socket.terminate();
        done(101);
      });
      socket.once("unexpected-response", (_request, response) => {
        socket.terminate();
        done(response.statusCode ?? 0);
      });
      // intentionally ignored: `unexpected-response` has told the reason already
      socket.on("error", () => undefined);
    });
  const ticketOf = async (browser: Browser) => {
    const answer: Answer = await browser.post("/auth/ws-ticket");
    return (JSON.parse(answer.text) as { data: { ticket: string } }).data.ticket;
  };

  it("needs the exact host and origin, like every other request", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const port = portOf(server);
    const origin = server.origin;
    const words = async () => ["stream.v1", `ticket.${await ticketOf(browser)}`];
    expect(await shake(server, { origin }, await words())).toBe(101);
    expect(await shake(server, {}, await words())).toBe(403);
    for (const other of ["null", `http://localhost:${port}`, `https://127.0.0.1:${port}`])
      expect(await shake(server, { origin: other }, await words())).toBe(403);
    for (const host of [`localhost:${port}`, `rebind.example:${port}`])
      expect(await shake(server, { origin, host }, await words())).toBe(421);
    expect(await shake(server, { origin, "x-forwarded-for": "x" }, await words())).toBe(403);
    expect(await shake(server, { origin }, await words(), "/ws/v1/other")).toBe(400);
  });

  it("needs a ticket, which is good once and never stands in the address", async () => {
    let now = Date.parse("2026-03-02T10:00:00Z");
    const server = await serve({ now: () => now });
    const browser = await Browser.signIn(server);
    const { origin } = server;
    const ticket = await ticketOf(browser);
    const withCookie = { origin, cookie: browser.cookie };
    expect(await shake(server, withCookie, ["stream.v1"])).toBe(401);
    expect(await shake(server, withCookie, [])).toBe(401);
    expect(await shake(server, withCookie, ["stream.v1", "ticket.wrong"])).toBe(401);
    expect(await shake(server, withCookie, ["stream.v1"], `${URL_PATH}?ticket=${ticket}`)).toBe(
      400,
    );
    expect(await shake(server, { origin }, ["stream.v1", `ticket.${ticket}`])).toBe(101);
    expect(await shake(server, { origin }, ["stream.v1", `ticket.${ticket}`])).toBe(401);
    const late = await ticketOf(browser);
    now += 15_000;
    expect(await shake(server, { origin }, ["stream.v1", `ticket.${late}`])).toBe(401);
    const last = await ticketOf(browser);
    now += 14_999;
    expect(await shake(server, { origin }, ["stream.v1", `ticket.${last}`])).toBe(101);
  });

  it("leaves no connection behind when it was refused, also to a program that never closes its own end", async () => {
    const server = await serve();
    const port = portOf(server);
    const stubborn = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    let text = "";
    stubborn.on("data", (piece) => {
      text += String(piece);
    });
    // intentionally ignored: the server may cut the connection, and that is what this test waits for
    stubborn.on("error", () => undefined);
    const answered = new Promise((done) => stubborn.once("end", done));
    stubborn.write(
      `GET ${URL_PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    await answered;
    expect(text).toContain("403");
    const closed = server.close().then(() => "closed");
    const late = new Promise((done) => setTimeout(done, 5_000, "still open"));
    expect(await Promise.race([closed, late])).toBe("closed");
    stubborn.destroy();
  });

  it("is the only thing that its address is for", async () => {
    const server = await serve();
    expect(codeOf(await send(server, "GET", URL_PATH))).toBe("ERR_UPGRADE");
  });
});
