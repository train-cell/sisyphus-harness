/**
 * The connection of the library mode in the days of a real computer (plan §13 "after sleep"; R131): the network goes and comes, the library
 * writes its key files with rights of its own, and the server refuses a message that it has taken. Each case is the real `gateway` process.
 */
import { renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { SystemClock } from "@harness/cron";
import { describe, expect, it } from "vitest";
import { enqueueReply } from "../../gateways/src/core/outbox.ts";
import { QUESTIONS } from "../../gateways/src/core/questions.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { libraryScene, NUMBERS, OWNER, sentWith } from "./support/library-scene.ts";
import type { Workshop } from "./support/workshop.ts";

const STATUS = "Connections";

async function waiting(shop: Workshop, target: string): Promise<number> {
  const rows = await shop.at.system.call("ledger.outbox_pending", { target, limit: 50 });
  return (rows as unknown as unknown[]).length;
}

describe("the connection of the library mode", () => {
  it("a reply that is written while the network is gone goes out when it is back, and nobody is asked about it", async () => {
    const { shop, server, env } = await libraryScene();
    const gateway = await startGatewayProcess(shop, env);
    server.goOffline();
    await expect.poll(() => gateway.said(), { timeout: 30_000 }).toContain("connection closed");
    const late = {
      channel: "whatsapp",
      chat_id: OWNER,
      parts: ["a word from the time without a network"],
      idempotency_key: `hx-${"b".repeat(40)}`,
    };
    await enqueueReply(shop.at.system, late, new SystemClock());
    await new Promise((done) => setTimeout(done, 3_000));
    server.goOnline();
    await expect.poll(() => sentWith(server, "without a network"), { timeout: 30_000 }).toBe(1);
    expect(await waiting(shop, QUESTIONS)).toBe(0);
    await expect.poll(() => waiting(shop, "gateway/whatsapp"), { timeout: 30_000 }).toBe(0);
    await gateway.stop();
  });

  it("the files that the library writes for itself never keep the gateway from starting again, and are made private", async () => {
    const { shop, server, session, env } = await libraryScene();
    const first = await startGatewayProcess(shop, env);
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => waiting(shop, "gateway/whatsapp"), { timeout: 30_000 }).toBe(0);
    await first.kill();
    const key = join(session, "session-15555550100.0.json");
    const second = await startGatewayProcess(shop, env);
    expect(second.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(2);
    // The same for a new connection of the same process.
    server.cut();
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBe(3);
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(3);
    await second.stop();
    expect((statSync(key).mode & 0o777).toString(8)).toBe("600");
  });

  it("a kill while the library replaces its credentials leaves a session that is still paired", async () => {
    const { shop, server, session, env } = await libraryScene();
    // The library puts the old file beside as `.bak` before it puts the new one in its place: a kill between the two leaves only that one.
    renameSync(join(session, "creds.json"), join(session, "creds.json.bak"));
    const gateway = await startGatewayProcess(shop, env);
    expect(gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    await gateway.stop();
  });

  it("with a paired session and no word about the mode, the library is used, and the program does not speak of a mock mode", async () => {
    const { shop, server } = await libraryScene();
    const gateway = await startGatewayProcess(shop, { APP_GATEWAY_MODE: "", ...NUMBERS });
    expect(gateway.first).toMatchObject({ channels: ["whatsapp"] });
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    await gateway.stop();
  });

  it("a message that the server takes and then refuses is not counted as sent: the owner is asked", async () => {
    const { shop, server, env } = await libraryScene();
    server.refusesAfter = true;
    const gateway = await startGatewayProcess(shop, env);
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => waiting(shop, QUESTIONS), { timeout: 30_000 }).toBe(1);
    expect(await waiting(shop, "gateway/whatsapp")).toBe(1);
    expect(sentWith(server, STATUS)).toBe(1);
    await gateway.stop();
  });
});
