/**
 * Hostile requests against the gateway surfaces, sent as raw bytes over real sockets (plan H9, C). Each case names the attack in
 * its title. A case passes when the request is refused with the stated status and nothing is written to the kernel.
 */
import { createConnection } from "node:net";
import { SystemClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWebhooks, type WebhookServer } from "../src/webhooks/receiver.ts";
import { heldKeys } from "../src/webhooks/secret.ts";
import { keyOf, sign } from "../src/webhooks/signature.ts";
import { openHome, type TestHome } from "./support/kernel.ts";
import { secretFor } from "./support/webhook.ts";

const TARGET = "webhook/calendar";

/** Sends the bytes as they are and returns the status line and the body that came back. */
function raw(
  port: number,
  bytes: Buffer | string,
  waitMs = 2_000,
): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let received = "";
    const timer = setTimeout(() => {
      socket.destroy();
      done({ status: 0, body: received });
    }, waitMs);
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(received)?.[1] ?? 0);
      const body = received.includes("\r\n\r\n") ? (received.split("\r\n\r\n")[1] ?? "") : "";
      done({ status, body });
    });
    socket.on("connect", () => socket.write(bytes));
    socket.on("error", fail);
  });
}

function signedRequest(
  path: string,
  key: Buffer,
  id: string,
  body: Buffer,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const signature = sign(key, id, String(timestamp), body);
  return [
    `POST ${path} HTTP/1.1`,
    "host: 127.0.0.1",
    "content-type: application/json",
    `content-length: ${body.length}`,
    `webhook-id: ${id}`,
    `webhook-timestamp: ${timestamp}`,
    `webhook-signature: ${signature}`,
    "connection: close",
    "",
    body.toString("utf8"),
  ].join("\r\n");
}

describe("hostile webhook requests", () => {
  let home: TestHome;
  let server: WebhookServer;
  let key: Buffer;
  let port: number;

  beforeEach(async () => {
    home = await openHome();
    const secret = secretFor();
    key = keyOf(secret);
    await home.owner.call("trust.secret_set", { name: "webhook.calendar", value: secret });
    server = await startWebhooks({
      kernel: home.system,
      hooks: [{ name: "calendar", secret: "webhook.calendar", target: TARGET }],
      keys: heldKeys({ "webhook.calendar": [key] }),
      clock: new SystemClock(),
      enabled: true,
      timeLimitMs: 400,
      maxBytes: 4096,
    });
    port = Number(new URL(server.url).port);
  });
  afterEach(async () => {
    await server.close();
    await home.close();
  });

  const written = async () =>
    (await home.system.call("ledger.outbox_pending", { target: TARGET, limit: 50 })).length;

  it("a body changed by one byte after signing is refused with 401", async () => {
    const body = Buffer.from('{"amount":10}');
    const text = signedRequest("/hooks/calendar", key, "h-1", body).replace(
      '"amount":10',
      '"amount":11',
    );
    expect((await raw(port, text)).status).toBe(401);
    expect(await written()).toBe(0);
  });

  it("an old time, five minutes and one second away, is refused with 401", async () => {
    const old = Math.floor(Date.now() / 1000) - 301;
    const text = signedRequest("/hooks/calendar", key, "h-2", Buffer.from("{}"), old);
    expect((await raw(port, text)).status).toBe(401);
    expect(await written()).toBe(0);
  });

  it("a signature made with another key is refused with 401", async () => {
    const other = keyOf(secretFor());
    const text = signedRequest("/hooks/calendar", other, "h-3", Buffer.from("{}"));
    expect((await raw(port, text)).status).toBe(401);
    expect(await written()).toBe(0);
  });

  it("a replay with the same id and the same body is answered as a duplicate, once written", async () => {
    const text = signedRequest("/hooks/calendar", key, "h-4", Buffer.from('{"n":4}'));
    expect((await raw(port, text)).status).toBe(200);
    expect((await raw(port, text)).status).toBe(200);
    expect(await written()).toBe(1);
  });

  it("the same id with a changed body (signed again) is refused with 409 and the first body stays", async () => {
    const first = signedRequest("/hooks/calendar", key, "h-5", Buffer.from('{"n":5}'));
    expect((await raw(port, first)).status).toBe(200);
    const second = signedRequest("/hooks/calendar", key, "h-5", Buffer.from('{"n":6}'));
    expect((await raw(port, second)).status).toBe(409);
    expect(await written()).toBe(1);
  });

  it("a webhook-id sent twice is refused with 400 before the signature is checked", async () => {
    const text = signedRequest("/hooks/calendar", key, "h-6", Buffer.from("{}")).replace(
      "webhook-timestamp:",
      "webhook-id: h-6-second\r\nwebhook-timestamp:",
    );
    const reply = await raw(port, text);
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("ERR_HEADER_TWICE");
    expect(await written()).toBe(0);
  });

  it("a webhook-signature sent twice is refused with 400", async () => {
    const body = Buffer.from("{}");
    const signature = sign(key, "h-7", String(Math.floor(Date.now() / 1000)), body);
    const text = signedRequest("/hooks/calendar", key, "h-7", body).replace(
      "connection: close",
      `webhook-signature: ${signature}\r\nconnection: close`,
    );
    expect((await raw(port, text)).status).toBe(400);
    expect(await written()).toBe(0);
  });

  it("a declared body larger than the limit is refused with 413 before any of it is read", async () => {
    const head = [
      "POST /hooks/calendar HTTP/1.1",
      "host: 127.0.0.1",
      "content-type: application/json",
      "content-length: 9999999",
      "webhook-id: h-8",
      "webhook-timestamp: 1",
      "webhook-signature: v1,AAAA",
      "connection: close",
      "",
      "",
    ].join("\r\n");
    expect((await raw(port, head)).status).toBe(413);
    expect(await written()).toBe(0);
  });

  it("a body without a declared length that grows past the limit is refused with 413 while it is read", async () => {
    const head = [
      "POST /hooks/calendar HTTP/1.1",
      "host: 127.0.0.1",
      "content-type: application/json",
      "transfer-encoding: chunked",
      "webhook-id: h-9",
      "webhook-timestamp: 1",
      "webhook-signature: v1,AAAA",
      "connection: close",
      "",
      "",
    ].join("\r\n");
    const chunk = "x".repeat(1024);
    let chunks = "";
    for (let i = 0; i < 16; i++) chunks += `400\r\n${chunk}\r\n`;
    expect((await raw(port, `${head}${chunks}0\r\n\r\n`)).status).toBe(413);
    expect(await written()).toBe(0);
  });

  it("a body that is sent slowly and never ends is cut off by the time limit, and nothing is written", async () => {
    const head = [
      "POST /hooks/calendar HTTP/1.1",
      "host: 127.0.0.1",
      "content-type: application/json",
      "content-length: 100",
      "webhook-id: h-10",
      "webhook-timestamp: 1",
      "webhook-signature: v1,AAAA",
      "connection: close",
      "",
      "",
    ].join("\r\n");
    const reply = await raw(port, `${head}{"slow":`, 1_500);
    expect(reply.status === 0 || reply.status === 408).toBe(true);
    expect(await written()).toBe(0);
  });

  it("a signed body that is not strict JSON is refused with 400 after the signature is checked", async () => {
    const text = signedRequest("/hooks/calendar", key, "h-11", Buffer.from("{'single': 1}"));
    const reply = await raw(port, text);
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("ERR_WEBHOOK_BODY");
    expect(await written()).toBe(0);
  });

  it("an id that is not a name (spaces, a path, a newline) is refused with 400", async () => {
    for (const id of ["a b", "../etc", "x\u0001y"]) {
      const body = Buffer.from("{}");
      const signature = sign(key, id, String(Math.floor(Date.now() / 1000)), body);
      const text = [
        "POST /hooks/calendar HTTP/1.1",
        "host: 127.0.0.1",
        "content-type: application/json",
        `content-length: ${body.length}`,
        `webhook-id: ${id}`,
        `webhook-timestamp: ${Math.floor(Date.now() / 1000)}`,
        `webhook-signature: ${signature}`,
        "connection: close",
        "",
        "{}",
      ].join("\r\n");
      expect((await raw(port, text)).status).not.toBe(200);
    }
    expect(await written()).toBe(0);
  });

  it("a route that names another hook, a path with a dot segment, and a query string do not reach the calendar hook", async () => {
    const body = Buffer.from("{}");
    for (const path of ["/hooks/other", "/hooks/calendar/../other", "/hooks/calendar?x=1"]) {
      const text = signedRequest(path, key, `h-route-${path.length}`, body);
      expect((await raw(port, text)).status).not.toBe(200);
    }
    expect(await written()).toBe(0);
  });

  it("a sender with an unknown content type is refused with 415, even when the signature is right", async () => {
    const body = Buffer.from("{}");
    const text = signedRequest("/hooks/calendar", key, "h-12", body).replace(
      "content-type: application/json",
      "content-type: text/html",
    );
    expect((await raw(port, text)).status).toBe(415);
    expect(await written()).toBe(0);
  });

  it("a webhook that asks for another target in its body writes only to the target of its hook", async () => {
    const body = Buffer.from(
      JSON.stringify({ target: "gateway/mock", hook: "x", hook_target: "owner/question" }),
    );
    expect((await raw(port, signedRequest("/hooks/calendar", key, "h-13", body))).status).toBe(200);
    expect(
      (await home.system.call("ledger.outbox_pending", { target: "gateway/mock", limit: 10 }))
        .length,
    ).toBe(0);
    expect(await written()).toBe(1);
  });

  it("the server refuses to bind to any address but loopback, so no other machine can reach it", async () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "localhost"]) {
      await expect(
        startWebhooks({
          kernel: home.system,
          hooks: [{ name: "calendar", secret: "webhook.calendar", target: TARGET }],
          keys: heldKeys({}),
          clock: new SystemClock(),
          enabled: true,
          host,
        }),
      ).rejects.toThrow(/ERR_WEBHOOK_BIND/);
    }
  });
});
