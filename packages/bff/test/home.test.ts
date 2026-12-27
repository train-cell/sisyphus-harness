/**
 * The home-network listener (plan Appendix C "Home network", "Pairing", "Device session", "Limits", "Metrics"). The kernel is real, the
 * listener is real HTTPS, and the certificate is made here by openssl. The listener binds 127.0.0.1 in the tests: the choice of a house
 * address is tested on its own (`home-address.test.ts`). A device is paired the way the owner's code says: the owner asks for four words,
 * and the device types them.
 */
import { request as plainRequest } from "node:http";
import { request as secureRequest } from "node:https";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Site, SiteNetworkRow } from "../src/index.ts";
import { WORDS } from "../src/pairing.ts";
import type { WebServer } from "../src/server.ts";
import {
  cookieOf,
  homePortOf,
  homeSend,
  type TestCertificate,
  testCertificate,
} from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf, dataOf, send, signIn } from "./support/web.ts";

let lab: Lab;
let certificate: TestCertificate;
beforeAll(async () => {
  lab = await Lab.open();
  certificate = testCertificate();
});
afterAll(() => lab.close());

interface Paired {
  readonly cookie: string;
  readonly csrf: string;
  readonly id: string;
  readonly origin: string;
}

const homeOptions = () => ({
  home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
});

const JSON_TYPE = { "content-type": "application/json" };

/** The owner asks for a code, and a device types it over the home-network listener. */
async function pair(server: WebServer, browser: Browser, name = "lab-phone"): Promise<Paired> {
  const offer = await browser.post("/devices/pair", {});
  const { words } = dataOf<{ words: string }>(offer);
  const paired = await homeSend(
    server,
    certificate,
    "POST",
    "/api/v1/devices/pair/redeem",
    { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
    JSON.stringify({ words, name }),
  );
  expect(paired.status).toBe(201);
  const data = dataOf<{ device: { device_id: string }; csrf_token: string }>(paired);
  return {
    cookie: cookieOf(paired).pair,
    csrf: data.csrf_token,
    id: data.device.device_id,
    origin: server.homeOrigin ?? "",
  };
}

/** A request of the device, with its own cookie and token, over the home-network listener. */
const asDevice =
  (server: WebServer, device: Paired) =>
  (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    homeSend(
      server,
      certificate,
      method,
      path,
      {
        ...JSON_TYPE,
        cookie: device.cookie,
        "x-csrf-token": device.csrf,
        origin: device.origin,
        ...headers,
      },
      body === undefined ? undefined : JSON.stringify(body),
    );

describe("the home-network listener", () => {
  it("answers the mobile routes, and every other path is not found there", async () => {
    const server = await lab.serve(homeOptions());
    const health = await homeSend(server, certificate, "GET", "/api/v1/health");
    expect(health.status).toBe(200);
    for (const [method, path] of [
      ["GET", "/api/v1/devices"],
      ["GET", "/"],
      ["POST", "/api/v1/auth/session"],
      ["GET", "/metrics"],
    ] as const) {
      const answer = await homeSend(
        server,
        certificate,
        method,
        path,
        { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
        method === "POST" ? "{}" : undefined,
      );
      expect(answer.status, `${method} ${path}`).toBe(404);
    }
  });

  it("is on in the table of the network only when this server has an address on the home network", async () => {
    const row = (id: string): SiteNetworkRow => ({
      ...{ id, files: ["packages/bff/src/server.ts"], setting: "web --home-lan", canBeOff: true },
      ...{ default: "off", reach: "home_network", on_now: false, host: null },
    });
    const network = async () => ({ rows: [row("home_network"), row("webhooks")] });
    // stands in: the command line, which gives the table of the network. The server only puts into it whether it has a home address.
    const ports = { ...lab.ports, site: { network } as unknown as Site };
    for (const [options, isOn] of [
      [{ ports }, false],
      [{ ports, ...homeOptions() }, true],
    ] as const) {
      const browser = await Browser.signIn(await lab.serve(options), ALL);
      const { rows } = await browser.read<{ rows: SiteNetworkRow[] }>("/network");
      expect(rows.map(({ id, on_now }) => [id, on_now])).toEqual([
        ["home_network", isOn],
        ["webhooks", false],
      ]);
    }
  });

  it("is not answered by a plain HTTP request, and a device that does not trust the certificate cannot reach it", async () => {
    const server = await lab.serve(homeOptions());
    const port = homePortOf(server);
    const plain = await new Promise<number>((done) => {
      const sent = plainRequest({ host: "127.0.0.1", port, path: "/api/v1/health" }, (response) => {
        response.resume();
        done(response.statusCode ?? 0);
      });
      sent.once("error", () => done(0));
      sent.end();
    });
    expect(plain).not.toBe(200);
    const untrusting = await new Promise<string>((done) => {
      const sent = secureRequest({ host: "127.0.0.1", port, path: "/api/v1/health" }, () =>
        done("answered"),
      );
      sent.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
      sent.end();
    });
    expect(untrusting).not.toBe("answered");
  });

  it("the owner asks for four words, and a device that types them gets a session of its own with a Secure cookie", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const offer = await browser.post("/devices/pair", {});
    expect(offer.status).toBe(201);
    const { words, expires_at } = dataOf<{ words: string; expires_at: string }>(offer);
    expect(words.split(" ")).toHaveLength(4);
    for (const word of words.split(" ")) expect(WORDS).toContain(word);
    expect(Date.parse(expires_at)).toBeGreaterThan(Date.now());
    const paired = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words, name: "lab-phone" }),
    );
    expect(paired.status).toBe(201);
    const cookie = cookieOf(paired);
    expect(cookie.attributes).toContain("HttpOnly");
    expect(cookie.attributes).toContain("Secure");
    expect(cookie.attributes).toContain("SameSite=Strict");
    const data = dataOf<{ device: { device_id: string; name: string }; csrf_token: string }>(
      paired,
    );
    expect(data.device.name).toBe("lab-phone");
    expect(paired.text).not.toContain("device_token");
    const device: Paired = {
      cookie: cookie.pair,
      csrf: data.csrf_token,
      id: data.device.device_id,
      origin: server.homeOrigin ?? "",
    };
    const ask = asDevice(server, device);
    expect((await ask("GET", "/api/v1/auth/session")).status).toBe(200);
    // The rows of this computer have no list there: a phone needs none, so it is not told of them.
    expect((await ask("GET", "/api/v1/capabilities")).status).toBe(404);
    const approvals = await ask("GET", "/api/v1/approvals");
    expect(approvals.status).toBe(200);
    expect(approvals.headers["cache-control"]).toBe("no-store");
    // The owner's routes are not the device's, on this listener or on the other one.
    expect(codeOf(await ask("GET", "/api/v1/devices"))).toBe("ERR_NOT_FOUND");
    const onLocal = await send(server, "GET", "/api/v1/auth/session", {
      cookie: device.cookie,
      "x-csrf-token": device.csrf,
    });
    expect(onLocal.status).toBe(401);
    // The sign-in of the terminal is not Secure: it is for this computer only.
    const local = await signIn(server, server.code(ALL));
    expect(cookieOf(local).attributes).not.toContain("Secure");
  });

  it("a wrong word is counted, and the fifth ends the code", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const { words } = dataOf<{ words: string }>(await browser.post("/devices/pair", {}));
    const wrong = words
      .split(" ")
      .map((word) => (word === "apple" ? "arrow" : "apple"))
      .join(" ");
    const tries = [];
    for (let at = 0; at < 4; at += 1)
      tries.push(
        await homeSend(
          server,
          certificate,
          "POST",
          "/api/v1/devices/pair/redeem",
          { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
          JSON.stringify({ words: wrong, name: "lab-phone" }),
        ),
      );
    for (const answer of tries) expect(codeOf(answer)).toBe("ERR_PAIRING");
    const fifth = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words: wrong, name: "lab-phone" }),
    );
    expect([fifth.status, codeOf(fifth)]).toEqual([429, "ERR_TOO_MANY"]);
    // The code is gone now, even the right words do not pair.
    const right = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words, name: "lab-phone" }),
    );
    expect(codeOf(right)).toBe("ERR_PAIRING");
  });

  it("a code is good for two minutes, and then it is not valid any more", async () => {
    let clock = Date.parse("2026-12-25T10:00:00Z");
    const server = await lab.serve({ ...homeOptions(), now: () => clock });
    const browser = await Browser.signIn(server);
    const { words, expires_at } = dataOf<{ words: string; expires_at: string }>(
      await browser.post("/devices/pair", {}),
    );
    expect(Date.parse(expires_at) - clock).toBe(2 * 60_000);
    clock += 2 * 60_000 + 1_000;
    const late = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words, name: "lab-phone" }),
    );
    expect([late.status, codeOf(late)]).toEqual([401, "ERR_PAIRING"]);
  });

  it("the next code makes the one before it worth nothing", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const first = dataOf<{ words: string }>(await browser.post("/devices/pair", {})).words;
    const second = dataOf<{ words: string }>(await browser.post("/devices/pair", {})).words;
    const old = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words: first, name: "lab-phone" }),
    );
    expect(codeOf(old)).toBe("ERR_PAIRING");
    const paired = await homeSend(
      server,
      certificate,
      "POST",
      "/api/v1/devices/pair/redeem",
      { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
      JSON.stringify({ words: second, name: "lab-phone" }),
    );
    expect(paired.status).toBe(201);
  });

  it("a device is not offered the switches of this computer: the auto-promotion, the away mode, the kill switch, the flags and cron are not found on the home listener", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const device = await pair(server, browser, "switch-probe");
    const ask = asDevice(server, device);
    for (const [method, path] of [
      ["PUT", "/api/v1/autopromote"],
      ["GET", "/api/v1/autopromote"],
      ["POST", "/api/v1/away"],
      ["PUT", "/api/v1/killswitch"],
      ["PUT", "/api/v1/flags"],
      ["POST", "/api/v1/cron"],
    ] as const) {
      const answer = await ask(method, path, { command_id: "device-probe-01", enabled: true });
      expect([method, path, answer.status]).toEqual([method, path, 404]);
    }
    // The mobile routes of the device still answer it.
    const sessions = await ask("GET", "/api/v1/sessions");
    expect(sessions.status).toBe(200);
  });

  it("a revoked device loses its session at once, and the owner's list no longer has it", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const device = await pair(server, browser);
    const ask = asDevice(server, device);
    expect((await ask("POST", "/api/v1/auth/ws-ticket", {})).status).toBe(201);
    const revoked = await browser.change("DELETE", `/devices/${device.id}`, {
      command_id: "device-revoke-0001",
    });
    expect(revoked.status).toBeLessThan(300);
    const after = await ask("GET", "/api/v1/auth/session");
    expect([after.status, codeOf(after)]).toEqual([401, "ERR_SESSION"]);
    const listed = await browser.read<{ devices: { device_id: string }[] }>("/devices");
    expect(listed.devices.map(({ device_id }) => device_id)).not.toContain(device.id);
  });

  it("a device asks at most 120 times a minute, and a body over 64 KiB is refused", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const large = await pair(server, browser, "large-phone");
    const big = await asDevice(server, large)("POST", "/api/v1/approvals/approval-x/approve", {
      command_id: "approve-large-01",
      payload_sha256: "a".repeat(70_000),
    });
    expect([big.status, codeOf(big)]).toEqual([413, "ERR_TOO_LARGE"]);

    const busy = await pair(server, browser, "busy-phone");
    const ask = asDevice(server, busy);
    for (let at = 0; at < 120; at += 1)
      expect((await ask("GET", "/api/v1/auth/session")).status).toBe(200);
    const refused = await ask("GET", "/api/v1/auth/session");
    expect([refused.status, codeOf(refused)]).toEqual([429, "ERR_TOO_MANY"]);
    expect(JSON.parse(refused.text).error.retry).toBe("safe");
  }, 120_000);

  it("a body that comes too slowly is cut off with a refusal that may be asked again", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const slow = await pair(server, browser, "slow-phone");
    const answer = await new Promise<{ status: number; text: string }>((done, fail) => {
      const sent = secureRequest(
        {
          host: "127.0.0.1",
          port: homePortOf(server),
          method: "POST",
          path: "/api/v1/approvals/approval-x/deny",
          ca: certificate.cert,
          agent: false,
          headers: {
            ...JSON_TYPE,
            cookie: slow.cookie,
            "x-csrf-token": slow.csrf,
            origin: slow.origin,
            "content-length": "200",
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            done({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      sent.once("error", fail);
      sent.write('{"command_id":');
      setTimeout(() => sent.end(), 10_500);
    });
    expect(answer.status).toBe(429);
    expect(JSON.parse(answer.text).error).toMatchObject({ code: "ERR_TOO_SLOW", retry: "safe" });
  }, 30_000);

  it("GET /metrics on this computer counts requests and refusals, and names no route, run, device or text", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const device = await pair(server, browser, "metric-phone");
    await send(server, "GET", "/api/v1/health", { host: "evil.example" });
    const metrics = await send(server, "GET", "/metrics");
    expect(metrics.status).toBe(200);
    expect(metrics.headers["content-type"]).toContain("text/plain");
    expect(metrics.text).toContain('harness_web_requests_total{group="auth",status="201"}');
    expect(metrics.text).toContain('harness_web_refusals_total{code="ERR_HOST"}');
    expect(metrics.text).toContain("harness_web_open_streams 0");
    expect(metrics.text).toContain("harness_web_runs_begun_total 0");
    for (const secret of [
      device.id,
      device.cookie,
      device.csrf,
      browser.cookie,
      "/api/v1",
      "metric-phone",
    ])
      expect(metrics.text).not.toContain(secret);
    expect((await homeSend(server, certificate, "GET", "/metrics")).status).toBe(404);
  });

  it("a device opens fewer streams at once than the person at this computer", async () => {
    const server = await lab.serve(homeOptions());
    const browser = await Browser.signIn(server);
    const device = await pair(server, browser, "stream-phone");
    const runId = "run-device-streams-1";
    await lab.run(runId);
    const opened: { status: number; close(): void }[] = [];
    try {
      for (let at = 0; at < 5; at += 1) {
        const stream = await new Promise<{ status: number; close(): void }>((done, fail) => {
          const sent = secureRequest(
            {
              host: "127.0.0.1",
              port: homePortOf(server),
              method: "GET",
              path: `/api/v1/runs/${runId}/events`,
              ca: certificate.cert,
              agent: false,
              headers: {
                cookie: device.cookie,
                "x-csrf-token": device.csrf,
                origin: device.origin,
                accept: "text/event-stream",
              },
            },
            (response) =>
              done({ status: response.statusCode ?? 0, close: () => response.destroy() }),
          );
          sent.once("error", fail);
          sent.end();
        });
        opened.push(stream);
      }
      expect(opened.slice(0, 4).map(({ status }) => status)).toEqual([200, 200, 200, 200]);
      expect(opened[4]?.status).toBe(429);
    } finally {
      for (const stream of opened) stream.close();
    }
  });
});
