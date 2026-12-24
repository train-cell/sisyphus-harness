/** The webhook receiver over real HTTP on loopback, with the real kernel behind it (plan H9). */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SystemClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWebhooks, type WebhookServer } from "../../src/webhooks/receiver.ts";
import { heldKeys, kernelKeySource } from "../../src/webhooks/secret.ts";
import { keyOf } from "../../src/webhooks/signature.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { postSigned, secretFor } from "../support/webhook.ts";

describe("webhook receiver", () => {
  let home: TestHome;
  let server: WebhookServer;
  let secret: string;
  let key: Buffer;
  const hooks = [{ name: "calendar", secret: "webhook.calendar", target: "webhook/calendar" }];

  beforeEach(async () => {
    home = await openHome();
    secret = secretFor();
    key = keyOf(secret);
    await home.owner.call("trust.secret_set", { name: "webhook.calendar", value: secret });
    server = await startWebhooks({
      enabled: true,
      kernel: home.system,
      hooks,
      keys: heldKeys({ "webhook.calendar": [key] }),
      clock: new SystemClock(),
    });
  });
  afterEach(async () => {
    await server.close();
    await home.close();
  });

  const waiting = async (target: string) =>
    home.system.call("ledger.outbox_pending", { target, limit: 50 });

  it("accepts a signed event in Greek and English, and writes it to the target of its hook", async () => {
    const reply = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-1",
      key,
      event: { text: "Αύριο στις 9, tomorrow at 9" },
    });
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual({ accepted: true });
    const rows = await waiting("webhook/calendar");
    expect(rows).toHaveLength(1);
    expect(payloadEvent(rows)).toMatchObject({ text: "Αύριο στις 9, tomorrow at 9" });
  });

  it("the same signed request again is a duplicate, and no second event is written", async () => {
    await postSigned(server.url, "/hooks/calendar", { id: "evt-2", key, event: { n: 1 } });
    const again = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-2",
      key,
      event: { n: 1 },
    });
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ duplicate: true });
    expect(await waiting("webhook/calendar")).toHaveLength(1);
  });

  it("a redelivery of the same id and body, sent a minute later with a new time, is a duplicate and not a conflict", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(
      (
        await postSigned(server.url, "/hooks/calendar", {
          id: "evt-redeliver",
          key,
          event: { n: 9 },
          timestamp: now - 60,
        })
      ).status,
    ).toBe(200);
    const again = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-redeliver",
      key,
      event: { n: 9 },
      timestamp: now,
    });
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ duplicate: true });
    expect(await waiting("webhook/calendar")).toHaveLength(1);
  });

  it("the same id with another body is refused as a replay, and what was accepted stays", async () => {
    await postSigned(server.url, "/hooks/calendar", { id: "evt-3", key, event: { amount: 10 } });
    const changed = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-3",
      key,
      event: { amount: 1000 },
    });
    expect(changed.status).toBe(409);
    expect(changed.json).toMatchObject({ error: { code: "ERR_WEBHOOK_REPLAY" } });
    const rows = await waiting("webhook/calendar");
    expect(rows).toHaveLength(1);
    expect(payloadEvent(rows)).toMatchObject({ amount: 10 });
  });

  it("writes an event only to the target its own hook names, whatever the body asks for", async () => {
    const reply = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-4",
      key,
      event: { target: "gateway/mock", hook: "other", channel: "whatsapp" },
    });
    expect(reply.status).toBe(200);
    expect(await waiting("gateway/mock")).toHaveLength(0);
    expect(await waiting("webhook/calendar")).toHaveLength(1);
  });

  it("an ID that was accepted is still a duplicate after the kernel is killed and started", async () => {
    await postSigned(server.url, "/hooks/calendar", { id: "evt-5", key, event: { n: 5 } });
    await server.close();
    await home.crashAndRestart();
    server = await startWebhooks({
      enabled: true,
      kernel: home.system,
      hooks,
      keys: heldKeys({ "webhook.calendar": [key] }),
      clock: new SystemClock(),
    });
    const again = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-5",
      key,
      event: { n: 5 },
    });
    expect(again.json).toEqual({ duplicate: true });
    expect(await waiting("webhook/calendar")).toHaveLength(1);
  });

  it("an unknown hook gets 404, a GET gets 405, and another content type gets 415; nothing is written", async () => {
    const unknown = await postSigned(server.url, "/hooks/unknown", { id: "evt-6", key, event: {} });
    expect(unknown.status).toBe(404);
    const get = await fetch(`${server.url}/hooks/calendar`, { method: "GET" });
    expect(get.status).toBe(405);
    const text = await postSigned(server.url, "/hooks/calendar", {
      id: "evt-7",
      key,
      event: {},
      contentType: "text/plain",
    });
    expect(text.status).toBe(415);
    expect(await waiting("webhook/calendar")).toHaveLength(0);
  });

  it("a hook whose key the kernel will not give to a verifier refuses with 503, and writes nothing", async () => {
    await server.close();
    server = await startWebhooks({
      enabled: true,
      kernel: home.system,
      hooks,
      keys: kernelKeySource(home.system),
      clock: new SystemClock(),
    });
    const reply = await postSigned(server.url, "/hooks/calendar", { id: "evt-8", key, event: {} });
    expect(reply.status).toBe(503);
    expect(reply.json).toMatchObject({ error: { code: "ERR_WEBHOOK_KEY_UNAVAILABLE" } });
    expect(await waiting("webhook/calendar")).toHaveLength(0);
  });

  it("is off unless the owner switches it on: nothing listens and nothing is written", async () => {
    await expect(
      startWebhooks({ kernel: home.system, hooks, keys: heldKeys({}), clock: new SystemClock() }),
    ).rejects.toThrow(/ERR_WEBHOOK_OFF/);
    await expect(
      startWebhooks({
        kernel: home.system,
        hooks,
        keys: heldKeys({}),
        clock: new SystemClock(),
        enabled: "yes",
      }),
    ).rejects.toThrow(/ERR_SWITCH/);
  });

  it("the secret is set in the kernel, and no file of the app home holds its value", async () => {
    const status = await home.system.call("trust.secret_status", { name: "webhook.calendar" });
    expect(status).toMatchObject({ is_set: true });
    expect(filesHolding(home.home, secret)).toEqual([]);
  });
});

/** The event of the one row that waits. Throws when there is none, so a test cannot pass on an empty outbox. */
function payloadEvent(rows: readonly { payload: unknown }[]): unknown {
  const row = rows[0];
  if (row === undefined) throw new Error("no row waits in the outbox");
  return (row.payload as { event: unknown }).event;
}

/** Every regular file under a folder whose bytes hold the text. Sockets are skipped: they hold no bytes to read. */
function filesHolding(folder: string, text: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const info = statSync(path);
    if (info.isDirectory()) found.push(...filesHolding(path, text));
    else if (info.isFile() && readFileSync(path).includes(text)) found.push(path);
  }
  return found;
}
