/** Signing in, the session of a browser and what each route asks for before it answers (plan Appendix C). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { readPage } from "../src/page.ts";
import { TABLE } from "../src/table.ts";
import type { HealthInside, NewSession } from "../src/wire.ts";
import {
  ALL,
  type Answer,
  Browser,
  closeServers,
  codeOf,
  dataOf,
  portOf,
  send,
  serve,
  signIn,
} from "./support/web.ts";

afterEach(closeServers);

const START = Date.parse("2026-03-02T10:00:00Z");

/** Every route of the table below the prefix that needs a session: the table is the one list of them. */
const ROUTES = TABLE.filter(({ path, who }) => path.startsWith("/api/v1/") && who !== "public").map(
  ({ method, path }) => [method, path.slice("/api/v1".length)] as const,
);
/** The routes of the table that this build does not have, with the reason in the table. */
const UNBUILT = TABLE.filter(
  ({ path, missing }) => path.startsWith("/api/v1/") && missing !== null,
);

describe("the code of the terminal", () => {
  it("opens one session, once", async () => {
    let signedIn = 0;
    const server = await serve({
      onSignIn: () => {
        signedIn += 1;
      },
    });
    const code = server.code(ALL);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect((await signIn(server, code)).status).toBe(201);
    const again = await signIn(server, code);
    expect([again.status, codeOf(again), signedIn]).toEqual([401, "ERR_CODE", 1]);
  });

  it("is worth nothing after ten minutes, after five wrong tries and after the next code", async () => {
    let now = START;
    const server = await serve({ now: () => now });
    const late = server.code(ALL);
    now += 10 * 60_000;
    expect((await signIn(server, late)).status).toBe(401);

    const tried = server.code(ALL);
    const tries: number[] = [];
    for (let at = 0; at < 5; at += 1) tries.push((await signIn(server, "0000-0000")).status);
    expect(tries).toEqual([401, 401, 401, 401, 429]);
    expect((await signIn(server, tried)).status).toBe(401);

    const old = server.code(ALL);
    const fresh = server.code(ALL);
    expect((await signIn(server, old)).status).toBe(401);
    expect((await signIn(server, fresh)).status).toBe(201);
  });

  it("is read as a person types it, also with small letters and a Greek keyboard", async () => {
    const server = await serve();
    const typed = [
      (code: string) => code.toLowerCase().replace("-", ""),
      (code: string) => ` ${code.replace("-", "  ")} `,
      (code: string) => code.replaceAll("0", "O").replaceAll("1", "l"),
      (code: string) => code.replaceAll("A", "Α").replaceAll("E", "Ε").replaceAll("X", "Χ"),
    ];
    for (const as of typed) expect((await signIn(server, as(server.code(ALL)))).status).toBe(201);
  });
});

describe("a session", () => {
  it("lies in a cookie that no script and no other site gets", async () => {
    const server = await serve();
    const answer = await signIn(server, server.code(ALL));
    const [cookie = ""] = [answer.headers["set-cookie"] ?? ""].flat();
    const [pair = "", ...rules] = cookie.split("; ");
    expect(pair).toMatch(new RegExp(`^session_${portOf(server)}=[\\w-]{43}$`));
    expect(rules).toEqual(expect.arrayContaining(["HttpOnly", "SameSite=Strict", "Path=/api/v1"]));
    // Twelve hours, less the moments between the two. It never lives longer than its session.
    const age = Number(rules.find((rule) => rule.startsWith("Max-Age="))?.slice("Max-Age=".length));
    expect(age).toBeLessThanOrEqual(43_200);
    expect(age).toBeGreaterThan(43_100);
    const key = pair.split("=")[1] ?? "";
    expect(answer.text).not.toContain(key);
    const { csrf_token, ...session } = dataOf<NewSession>(answer);
    expect(csrf_token).toMatch(/^[\w-]{43}$/);
    // The person at this computer is no phone, so nothing is said about what a phone may do.
    expect(session).toEqual({
      expires_at: expect.any(String),
      project: null,
      command: "harness",
      phone: null,
    });
    const both = { cookie: pair, "x-csrf-token": csrf_token };
    const later = await send(server, "GET", "/api/v1/auth/session", both);
    expect(dataOf(later)).toEqual(session);
    expect(later.text).not.toContain(csrf_token);
  });

  it("is not open to a program on another port that got the cookie from the browser", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const reads = [...ROUTES]
      .filter(([method]) => method === "GET")
      .map(([, path]) => `/api/v1${path.replace(/:\w+/g, "x")}`);
    expect(reads.length).toBeGreaterThan(20);
    for (const path of reads)
      for (const token of [undefined, "", "wrong", browser.csrf.slice(1)]) {
        const headers = { cookie: browser.cookie, "x-csrf-token": token };
        const answer = await send(server, "GET", path, headers);
        expect([path, answer.status, codeOf(answer)]).toEqual([path, 401, "ERR_SESSION"]);
      }
    const health = await send(server, "GET", "/api/v1/health", { cookie: browser.cookie });
    expect(dataOf(health)).toEqual({ status: "ok", api: 1 });
  });

  it("is needed on every route, and nothing in the address replaces it", async () => {
    const server = await serve();
    const { origin } = server;
    const headers = { origin, "content-type": "application/json", "x-csrf-token": "x" };
    const missing = ROUTES.map(([method, path]) => [method, path.replace(/:\w+/g, "x")] as const);
    expect(missing.length).toBeGreaterThan(70);
    for (const [method, path] of missing) {
      const answer = await send(
        server,
        method,
        `/api/v1${path}`,
        headers,
        method === "GET" ? "" : "{}",
      );
      expect([method, path, answer.status, codeOf(answer)]).toEqual([
        method,
        path,
        401,
        "ERR_SESSION",
      ]);
    }
    const browser = await Browser.signIn(server);
    const key = browser.cookie.split("=")[1];
    for (const word of [`?session=${key}`, `?token=${key}`, `?csrf=${browser.csrf}`])
      expect((await send(server, "GET", `/api/v1/auth/session${word}`)).status).toBe(401);
  });

  it("is not enough for a change: the token of the page has to come with it", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const changes = [...ROUTES];
    const refused: Answer[] = [];
    for (const [method, path] of changes) {
      if (method === "GET") continue;
      const at = path.replace(/:\w+/g, "x");
      for (const token of [undefined, "", "wrong", browser.csrf.slice(1)])
        refused.push(await browser.change(method, at, {}, { "x-csrf-token": token }));
    }
    expect(refused.length).toBeGreaterThan(100);
    expect(new Set(refused.map((one) => `${one.status} ${codeOf(one)}`))).toEqual(
      new Set(["403 ERR_CSRF"]),
    );
    // The token of another session is not the token of this one.
    const other = await Browser.signIn(server);
    const mixed = await browser.change(
      "POST",
      "/auth/ws-ticket",
      {},
      { "x-csrf-token": other.csrf },
    );
    expect(codeOf(mixed)).toBe("ERR_CSRF");
  });

  it("ends when the person signs out, after twelve hours, and with the server", async () => {
    let now = START;
    const server = await serve({ now: () => now });
    const first = await Browser.signIn(server);
    const second = await Browser.signIn(server);
    expect((await first.change("DELETE", "/auth/session")).status).toBe(200);
    expect((await first.get("/auth/session")).status).toBe(401);
    expect((await second.get("/auth/session")).status).toBe(200);
    now += 12 * 60 * 60_000 - 1;
    expect((await second.get("/auth/session")).status).toBe(200);
    now += 1;
    expect((await second.get("/auth/session")).status).toBe(401);
    const next = await serve();
    expect(
      (await send(next, "GET", "/api/v1/auth/session", { cookie: second.cookie })).status,
    ).toBe(401);
  });

  it("takes the place of the one that nobody has used for longest, when there are too many", async () => {
    let now = Date.now();
    const server = await serve({ now: () => now });
    const browsers: Browser[] = [];
    for (let at = 0; at < 8; at += 1) {
      now += 1_000;
      browsers.push(await Browser.signIn(server));
    }
    now += 1_000;
    const [first, second] = browsers;
    await first?.get("/auth/session");
    now += 1_000;
    const ninth = await Browser.signIn(server);
    expect((await second?.get("/auth/session"))?.status).toBe(401);
    for (const one of [first, ninth, ...browsers.slice(2)])
      expect((await one?.get("/auth/session"))?.status).toBe(200);
  });
});

describe("the answers", () => {
  it("say that a part is not built, and never make one up", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    for (const { method, path, missing } of UNBUILT) {
      const at = path.slice("/api/v1".length).replace(/:\w+/g, "x");
      const answer =
        method === "GET" ? await browser.get(at) : await browser.change(method, at, {});
      expect([method, path, answer.status]).toEqual([method, path, 501]);
      expect(JSON.parse(answer.text)).toEqual({
        v: 1,
        ok: false,
        error: { code: "ERR_UNAVAILABLE", message: missing, retry: "never" },
      });
    }
    const nowhere = await browser.get("/nothing");
    expect([nowhere.status, codeOf(nowhere)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("tell a stranger only that the server lives", async () => {
    const server = await serve();
    expect(dataOf(await send(server, "GET", "/api/v1/health"))).toEqual({ status: "ok", api: 1 });
    const inside = await (await Browser.signIn(server)).read<HealthInside>("/health");
    // What a test without a kernel gets, without the words of an error that nobody expected.
    expect(inside.kernel).toEqual({ status: "unavailable", code: "ERR_INTERNAL" });
    expect(inside.unavailable).toContain("GET /api/v1/doctor");
  });

  it("have the rules for the browser: no foreign program, no frame, nothing kept", async () => {
    const server = await serve();
    const page = await send(server, "GET", "/runs/run-1");
    expect([page.status, page.headers["content-type"]]).toEqual([200, "text/html; charset=utf-8"]);
    const refused = await send(server, "GET", "/", { host: "rebind.example" });
    for (const { headers } of [page, refused, await send(server, "GET", "/api/v1/nothing")]) {
      const rules = String(headers["content-security-policy"]);
      expect(rules).toContain("default-src 'none'");
      expect(rules).toContain("script-src 'self';");
      expect(rules).toContain("frame-ancestors 'none'");
      expect(rules).toContain("require-trusted-types-for 'script'");
      expect(rules).not.toMatch(/unsafe|\*|https?:|data:/);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
    }
    expect((await send(server, "GET", "/api/v1/health")).headers["cache-control"]).toBe("no-store");
  });

  it("have the page at every address of the Studio, and at no other", async () => {
    const server = await serve();
    for (const path of [
      "/",
      "/runs/run-1",
      "/review",
      "/learn/memory",
      "/settings/models/local",
      "/organs/weather",
    ])
      expect([path, (await send(server, "GET", path)).text]).toEqual([
        path,
        expect.stringContaining("<title>page"),
      ]);
    for (const path of ["/admin", "/learning", "/learn/", "/learn/a/b/c/d", "/runs", "/m"])
      expect([path, (await send(server, "GET", path)).status]).toEqual([path, 404]);
  });

  it("serve only the files of the page, whatever the address says", async () => {
    const server = await serve();
    expect((await send(server, "GET", "/assets/page-1.js")).status).toBe(200);
    expect((await send(server, "GET", "/assets/../index.html")).text).toContain("<title>page");
    for (const path of [
      "/assets/%2e%2e/%2e%2e/package.json",
      "/assets/..%2f..%2fpackage.json",
      "/etc/passwd",
      "/runs/",
      "/runs/a/b",
      "/learn/%2e%2e",
      "/package.json",
      "/assets/page-2.js",
    ]) {
      const { status } = await send(server, "GET", path);
      expect([path, [400, 404].includes(status)]).toEqual([path, true]);
    }
  });
});

describe("the files of the page", () => {
  const folder = mkdtempSync(join(tmpdir(), "page-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("are read from the build, and only those that a page is made of", async () => {
    await expect(readPage(join(folder, "nowhere"))).rejects.toThrow(/not built yet.* build$/);
    mkdirSync(join(folder, "assets"));
    writeFileSync(join(folder, "assets", "page-1.js"), "1");
    await expect(readPage(folder)).rejects.toMatchObject({ code: "ERR_UNAVAILABLE" });
    for (const name of ["index.html", "page.js.map", ".env"])
      writeFileSync(join(folder, name), "x");
    symlinkSync("/etc/hosts", join(folder, "hosts.html"));
    expect([...(await readPage(folder)).keys()].sort()).toEqual([
      "/assets/page-1.js",
      "/index.html",
    ]);
  });

  it("the phone's files are read like the Studio's: its hashed files are kept for a year, and its manifest, icons and worker are served by their type", async () => {
    const phone = mkdtempSync(join(tmpdir(), "phone-page-"));
    try {
      mkdirSync(join(phone, "m", "assets"), { recursive: true });
      mkdirSync(join(phone, "m", "icons"));
      writeFileSync(join(phone, "index.html"), "x");
      for (const name of [
        "index.html",
        "sw.js",
        "manifest.webmanifest",
        "icon.svg",
        "icons/icon-192.png",
        "assets/phone-1.js",
      ])
        writeFileSync(join(phone, "m", name), "1");
      const page = await readPage(phone);
      expect(page.get("/m/assets/phone-1.js")?.isFixed).toBe(true);
      expect(page.get("/m/index.html")?.isFixed).toBe(false);
      expect(page.get("/m/sw.js")?.isFixed).toBe(false);
      expect(page.get("/m/manifest.webmanifest")?.type).toBe("application/manifest+json");
      expect(page.get("/m/icon.svg")?.type).toBe("image/svg+xml");
      expect(page.get("/m/icons/icon-192.png")?.type).toBe("image/png");
    } finally {
      rmSync(phone, { recursive: true, force: true });
    }
  });
});

describe("the body of a change", () => {
  it("is strict JSON with the fields of its route", async () => {
    const server = await serve();
    const code = server.code(ALL);
    const at = "/api/v1/auth/session";
    const headers = { origin: server.origin, "content-type": "application/json" };
    const sends = (body: string | Buffer, more = {}) =>
      send(server, "POST", at, { ...headers, ...more }, body);
    const wrong: readonly [Answer, number][] = [
      [await sends(`{"code":"${code}","code":"${code}"}`), 400],
      [await sends(`{"code":"${code}","more":1}`), 400],
      [await sends(`{"code":["${code}"]}`), 400],
      [await sends(`["${code}"]`), 400],
      [await sends("null"), 400],
      [await sends(`{"code":"${code}"`), 400],
      [await sends(""), 400],
      [await sends(Buffer.from([0x7b, 0xff, 0x7d])), 400],
      [await sends(`{"code":"${code}"}`, { "content-type": "text/plain" }), 415],
      [await sends(`code=${code}`, { "content-type": "application/x-www-form-urlencoded" }), 415],
      [await sends(`{"code":"${" ".repeat(1 << 20)}"}`), 413],
    ];
    for (const [answer, status] of wrong) expect(answer.status).toBe(status);
    expect((await sends(`{"code":"${code}"}`)).status).toBe(201);
  });
});
