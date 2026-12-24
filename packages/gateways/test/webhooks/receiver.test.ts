/** The webhook receiver over real HTTP, with the real kernel that has the secret and checks the signatures (plan H9). */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitingRows } from "../../src/core/outbox.ts";
import { openHome, outboxRows, type TestHome } from "../support/kernel.ts";
import {
  nowSeconds,
  openWebhooks,
  postSigned,
  refusalOf,
  secretFor,
  sign,
  turn,
} from "../support/webhook.ts";

describe("webhook receiver", () => {
  let home: TestHome;
  let server: Awaited<ReturnType<typeof openWebhooks>>;
  let secret: string;
  const setSecret = (value: string, name = "webhook.calendar") =>
    home.owner.call("trust.secret_set", { name, value });

  beforeEach(async () => {
    home = await openHome();
    secret = secretFor();
    await setSecret(secret);
    await turn(home.owner, "webhooks", true);
    server = await openWebhooks(home);
  });
  afterEach(async () => {
    await server.close();
    await home.close();
  });

  const events = async (hook = "calendar"): Promise<unknown[]> =>
    (await waitingRows(home.system, `webhook/${hook}`)).map(
      (row) => (row.payload as { event: unknown }).event,
    );
  const post = (id: string, event: unknown, more = {}) =>
    postSigned(server.url, "/hooks/calendar", { id, secret, event, ...more });

  it("accepts a signed message in Greek and English on both addresses, and writes it into the room of its hook", async () => {
    const event = { text: "Αύριο στις 9, tomorrow at 9 🎉", target: "gateway/mock", hook: "build" };
    expect(await post("evt-1", event)).toEqual({ status: 200, json: { accepted: true } });
    const over6 = await postSigned(server.urls[1] ?? "", "/hooks/calendar", {
      id: "evt-2",
      secret,
      event: { n: 2 },
    });
    expect(over6.status).toBe(200);
    expect(await events()).toEqual([event, { n: 2 }]);
    // Whatever the body asks for: nothing else was written anywhere.
    expect(outboxRows(home.home)).toHaveLength(2);
    expect(server.troubles).toEqual([]);
  });

  it("the same message again is a duplicate, also with a new time and after the kernel was killed", async () => {
    await post("evt-2", { n: 1 }, { timestamp: nowSeconds() - 60 });
    expect(await post("evt-2", { n: 1 })).toEqual({ status: 200, json: { duplicate: true } });
    await home.crashAndRestart();
    // The store of secrets of a test lives in the kernel, so the owner gives it again. The receiver stays the same one.
    await setSecret(secret);
    await server.close();
    server = await openWebhooks(home);
    expect(await post("evt-2", { n: 1 })).toEqual({ status: 200, json: { duplicate: true } });
    expect(await events()).toEqual([{ n: 1 }]);
  });

  it("goes on by itself when the kernel under it was started again", async () => {
    const own = await KernelClient.connect({ appHome: home.home, as: "system" });
    await server.close();
    server = await openWebhooks({ ...home, system: own });
    expect((await post("evt-1", {})).status).toBe(200);
    await home.crashAndRestart();
    await setSecret(secret);
    await expect.poll(async () => (await post("evt-2", { n: 2 })).status).toBe(200);
    own.close();
  });

  it("the same ID with another body is refused, and what was accepted stays", async () => {
    await post("evt-3", { amount: 10 });
    expect(refusalOf(await post("evt-3", { amount: 1000 }))).toBe("409 ERR_WEBHOOK_REPLAY");
    expect(await events()).toEqual([{ amount: 10 }]);
  });

  it("while a key is changed both keys count, and the old one is worth nothing after it was taken away", async () => {
    const next = secretFor();
    const body = Buffer.from('{"a": 1}');
    const at = String(nowSeconds());
    await setSecret(`${next} ${secret}`);
    expect((await post("evt-old", {})).status).toBe(200);
    expect((await post("evt-new", {}, { secret: next })).status).toBe(200);
    const two = `${sign(secretFor(), "evt-two", at, body)} ${sign(next, "evt-two", at, body)}`;
    const list = { body, timestamp: Number(at), signatures: two };
    expect((await post("evt-two", undefined, list)).status).toBe(200);
    await setSecret(next);
    expect(refusalOf(await post("evt-late", {}))).toBe("401 ERR_WEBHOOK_SIGNATURE");
  });

  it("each hook has its own secret and its own IDs", async () => {
    const other = secretFor();
    await setSecret(other, "webhook.build");
    const to = (path: string, own: string) =>
      postSigned(server.url, path, { id: "evt-1", secret: own, event: { path } });
    expect((await to("/hooks/calendar", secret)).status).toBe(200);
    expect(refusalOf(await to("/hooks/build", secret))).toBe("401 ERR_WEBHOOK_SIGNATURE");
    expect(await to("/hooks/build", other)).toEqual({ status: 200, json: { accepted: true } });
    expect([await events(), await events("build")]).toEqual([
      [{ path: "/hooks/calendar" }],
      [{ path: "/hooks/build" }],
    ]);
  });

  it("a time five minutes away is taken and one more second is not, before and after now", async () => {
    await server.close();
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const now = clock.now().getTime() / 1000;
    server = await openWebhooks(home, { clock });
    const at = async (timestamp: number) =>
      refusalOf(await post(`evt-${timestamp}`, {}, { timestamp }));
    expect([await at(now - 300), await at(now + 300)]).toEqual(["200 -", "200 -"]);
    expect(await at(now - 301)).toBe("401 ERR_WEBHOOK_TIME");
    expect(await at(now + 301)).toBe("401 ERR_WEBHOOK_TIME");
  });

  it("a secret that is missing or is no key says 503 to the sender, and to the owner what is missing", async () => {
    const send = () => postSigned(server.url, "/hooks/build", { id: "e", secret, event: {} });
    expect(refusalOf(await send())).toBe("503 ERR_WEBHOOK_NOT_READY");
    await setSecret("no key at all", "webhook.build");
    const reply = await send();
    expect(refusalOf(reply)).toBe("503 ERR_WEBHOOK_NOT_READY");
    expect(JSON.stringify(reply.json)).not.toContain("webhook.build");
    expect(server.troubles.map((one) => one.code)).toEqual([
      "ERR_SECRET_MISSING",
      "ERR_SECRET_INVALID",
    ]);
    expect(outboxRows(home.home)).toEqual([]);
  });

  it("is off until the owner turns it on, and closes at once when the owner turns it off", async () => {
    await turn(home.owner, "webhooks", false);
    expect(refusalOf(await post("evt-1", {}))).toBe("503 ERR_WEBHOOK_OFF");
    await expect(openWebhooks(home)).rejects.toThrow(/ERR_WEBHOOK_OFF/);
    await turn(home.owner, "webhooks", true);
    expect((await post("evt-1", {})).status).toBe(200);
  });

  it("without a kernel it says so, keeps nothing, and serves the next request", async () => {
    await home.crashAndRestart();
    home.system.close();
    const own = await openWebhooks({ ...home, system: home.owner });
    expect(refusalOf(await postSigned(own.url, "/hooks/calendar", { id: "e", secret }))).toBe(
      "503 ERR_KERNEL_UNAVAILABLE",
    );
    expect(own.troubles.map((one) => one.code)).toEqual(["ERR_DENIED"]);
    const get = await fetch(`${own.url}/hooks/calendar`);
    expect([get.status, get.headers.get("allow")]).toEqual([405, "POST"]);
    await own.close();
  });

  it("the secret is in no file of the app home, whatever was asked with it", async () => {
    await post("evt-1", {});
    await post("evt-2", {}, { secret: secretFor() });
    const bare = secret.slice("whsec_".length);
    expect(filesHolding(home.home, bare)).toEqual([]);
  });
});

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
