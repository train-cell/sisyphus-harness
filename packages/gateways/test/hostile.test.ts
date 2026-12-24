/**
 * Hostile requests against the gateway surfaces, sent as raw bytes over real sockets (plan H9, C). Each case names the attack in
 * its title. A case passes when the request is refused with the stated status and nothing is written to the kernel.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { SystemClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LocalApi, startLocalApi } from "../src/openai/server.ts";
import { createToken } from "../src/openai/token.ts";
import { startWebhooks, type WebhookServer } from "../src/webhooks/receiver.ts";
import { heldKeys } from "../src/webhooks/secret.ts";
import { keyOf, sign } from "../src/webhooks/signature.ts";
import { openHome, type TestHome } from "./support/kernel.ts";
import { raw } from "./support/raw.ts";
import { secretFor } from "./support/webhook.ts";

const TARGET = "webhook/calendar";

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

describe("hostile requests to the local API", () => {
  let home: TestHome;
  let api: LocalApi;
  let token: string;

  beforeEach(async () => {
    home = await openHome();
    await mkdir(join(home.home, "gateway"), { recursive: true });
    const tokenFile = join(home.home, "gateway", "openai-token.sha256");
    token = await createToken(tokenFile);
    api = await startLocalApi({ enabled: true, kernel: home.system, tokenFile });
  });
  afterEach(async () => {
    await api.close();
    await home.close();
  });

  // A function, because the token is made in beforeEach, after a test file's top level has run.
  const authHeaders = () => ({ authorization: `Bearer ${token}` });

  it("a token pasted into the path is not a route: it is answered 404 and the token is not sent back", async () => {
    const reply = await fetch(`http://127.0.0.1:${api.port}/v1/${token}`, {
      headers: authHeaders(),
    });
    expect(reply.status).toBe(404);
    expect(await reply.text()).not.toContain(token);
  });

  it("a request line in absolute form, naming another host, is not answered as ours", async () => {
    const reply = await raw(
      api.port,
      `GET http://evil.example/v1/models HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nauthorization: Bearer ${token}\r\nconnection: close\r\n\r\n`,
    );
    expect(reply.status).toBe(404);
    expect(reply.body).not.toContain('"object":"list"');
  });

  it("a request with no token, or a wrong one, is refused with the OpenAI error for a bad key", async () => {
    const url = `http://127.0.0.1:${api.port}/v1/models`;
    for (const headers of [
      {},
      { authorization: "Bearer hxk_wrong" },
      { authorization: `Basic ${token}` },
    ]) {
      const reply = await fetch(url, { headers });
      expect(reply.status).toBe(401);
      expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(
        "invalid_api_key",
      );
    }
  });

  it("a token in the address line is refused with 400, and the token is not sent back", async () => {
    for (const query of [`?api_key=${token}`, `?token=${token}`, `?${token}`]) {
      const reply = await raw(
        api.port,
        `GET /v1/models${query} HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nconnection: close\r\n\r\n`,
      );
      expect(reply.status).toBe(400);
      expect(reply.body).toContain("query_not_allowed");
      expect(reply.body).not.toContain(token);
    }
  });

  it("a Host that is a name, a rebinding name, or another port is refused with 403", async () => {
    for (const host of [
      `localhost:${api.port}`,
      `evil.example:${api.port}`,
      `127.0.0.1.nip.io:${api.port}`,
      `127.0.0.1:1`,
      "127.0.0.1",
    ]) {
      const reply = await raw(
        api.port,
        `GET /v1/models HTTP/1.1\r\nhost: ${host}\r\nauthorization: Bearer ${token}\r\nconnection: close\r\n\r\n`,
      );
      expect(reply.status).toBe(403);
      expect(reply.body).toContain("forbidden");
    }
  });

  it("a request from a browser page (with an Origin) is refused and no CORS header is sent", async () => {
    for (const origin of ["https://evil.example", `http://127.0.0.1:${api.port}`]) {
      const reply = await raw(
        api.port,
        `GET /v1/models HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\norigin: ${origin}\r\nauthorization: Bearer ${token}\r\nconnection: close\r\n\r\n`,
      );
      expect(reply.status).toBe(403);
      expect(reply.body.toLowerCase()).not.toContain("access-control");
    }
    const preflight = await raw(
      api.port,
      `OPTIONS /v1/models HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\norigin: https://evil.example\r\naccess-control-request-method: GET\r\nconnection: close\r\n\r\n`,
    );
    expect(preflight.status).toBe(403);
    expect(preflight.body.toLowerCase()).not.toContain("access-control");
  });

  it("a method that is not used on a route is refused with 405 and a path that is not ours with 404 in the OpenAI shape", async () => {
    const put = await fetch(`http://127.0.0.1:${api.port}/v1/models`, {
      method: "PUT",
      headers: authHeaders(),
    });
    expect(put.status).toBe(405);
    const unknown = await fetch(`http://127.0.0.1:${api.port}/v1/files`, {
      headers: authHeaders(),
    });
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error: { type: string } }).error.type).toBe(
      "invalid_request_error",
    );
    const doubleSlash = await raw(
      api.port,
      `GET //v1/models HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nauthorization: Bearer ${token}\r\nconnection: close\r\n\r\n`,
    );
    expect(doubleSlash.status).toBe(404);
  });

  it("a chat body declared larger than one MiB is refused with 413 before it is read", async () => {
    const head = `POST /v1/chat/completions HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ncontent-length: 2097152\r\nconnection: close\r\n\r\n`;
    expect((await raw(api.port, head)).status).toBe(413);
  });

  it("a chat body with no declared length that grows past one MiB is refused with 413 while it is read", async () => {
    const head = `POST /v1/chat/completions HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n`;
    let chunks = "";
    for (let i = 0; i < 1100; i++) chunks += `400\r\n${"x".repeat(1024)}\r\n`;
    expect((await raw(api.port, `${head}${chunks}0\r\n\r\n`)).status).toBe(413);
  });

  it("a chat request with a wrong token is refused before its body is read", async () => {
    const head = `POST /v1/chat/completions HTTP/1.1\r\nhost: 127.0.0.1:${api.port}\r\nauthorization: Bearer hxk_wrong\r\ncontent-type: application/json\r\ncontent-length: 2097152\r\nconnection: close\r\n\r\n`;
    expect((await raw(api.port, head)).status).toBe(401);
  });
});
