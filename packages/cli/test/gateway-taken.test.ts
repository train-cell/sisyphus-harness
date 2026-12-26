/**
 * Every message of the owner is answered once: none is lost and none is answered twice, wherever the gateway is killed (plan §13, M6.4 brief;
 * R130). Each case starts the real `gateway` process on a real kernel. A kill is a real SIGKILL, and the restart is a new process on the same
 * home. The played channel brings all its messages again after a restart, as a channel may; the played library brings a message only once, so
 * there the program alone can keep it.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { installStandIn } from "../../gateways/test/support/standin-library.ts";
import { StandInServer } from "../../gateways/test/support/whatsapp-server.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
const OWNER_ID = `${OWNER}@s.whatsapp.net`;
/** The first words of the answers that are counted: each belongs to one kind of message. */
const STATUS = "Connections";
const HELP = "Commands.";

const typed = (words: string, id = `WA-${Math.random().toString(36).slice(2)}`) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: id,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text: words,
  received_at: "2026-12-25T07:00:00Z",
});

/** The gateway on a played channel, in a workshop of its own. */
async function playedScene() {
  const channel = await startFakeChannel();
  const shop = await Workshop.open({ keepsSecrets: true });
  onTestFinished(async () => {
    await channel.close();
    await shop.close();
    await closeReplays();
  });
  await shop.scene([says(text("Καλημέρα σου."))]);
  await setWhatsApp(shop.at.owner, true);
  const env = { APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: channel.url, ...NUMBERS };
  return { shop, channel, env };
}

const countOf = (channel: FakeChannel, words: string): number =>
  channel.arrived().filter((one) => one.text.includes(words)).length;

/** The gateway on the played library, with a session that the test writes as a paired one. */
async function libraryScene() {
  const server = await StandInServer.start();
  const shop = await Workshop.open({ keepsSecrets: true });
  onTestFinished(async () => {
    await server.close();
    await shop.close();
    await closeReplays();
  });
  await shop.scene([says(text("Καλημέρα σου."))]);
  await setWhatsApp(shop.at.owner, true);
  const session = join(shop.at.home, "gateways", "whatsapp", "session");
  mkdirSync(session, { recursive: true, mode: 0o700 });
  const creds = { registered: true, me: { id: `${ASSISTANT}:1@s.whatsapp.net` } };
  writeFileSync(join(session, "creds.json"), JSON.stringify(creds), { mode: 0o600 });
  chmodSync(session, 0o700);
  installStandIn(shop.at.home, server.url);
  server.goOnline();
  return { shop, server, env: { APP_GATEWAY_MODE: "library", ...NUMBERS } };
}

/** True while the message with these words waits for its answer, or its answer for the sending: both are rows of the kernel. */
async function isOnDisk(shop: Workshop, words: string): Promise<boolean> {
  for (const target of ["inbound-first/whatsapp", "gateway/whatsapp"]) {
    const rows = await shop.at.system.call("ledger.outbox_pending", { target, limit: 50 });
    if (JSON.stringify(rows).includes(words)) return true;
  }
  return false;
}

const sentWith = (server: StandInServer, words: string): number =>
  server.sent.filter((one) => JSON.stringify(one.content).includes(words)).length;

describe("a message of the owner, on the played channel", () => {
  it("a command that was answered before a kill is not answered again in other words", async () => {
    const { shop, channel, env } = await playedScene();
    const first = await startGatewayProcess(shop, env);
    channel.push(typed("/status"));
    await expect.poll(() => countOf(channel, STATUS), { timeout: 60_000 }).toBe(1);
    await first.kill();
    // The status has other numbers now: the kernel has one session more than when the answer was made.
    await shop.at.system.call("ledger.session_create", {
      project_id: "elsewhere",
      surface: "studio",
      mode: "ask",
      model_profile: "default",
    });
    const second = await startGatewayProcess(shop, env);
    // The channel brings every message again, and this one after them: when it is answered, the first has had its turn.
    channel.push(typed("/help"));
    await expect.poll(() => countOf(channel, HELP), { timeout: 60_000 }).toBe(1);
    expect(countOf(channel, STATUS)).toBe(1);
    await second.stop();
  });
});

describe("messages of the owner, when the gateway is killed at many moments", () => {
  /** The pauses between the first message on the disk and the kill, in milliseconds. */
  const MOMENTS = [0, 3, 6, 10, 15, 20, 26, 33, 41, 50, 70, 100];
  /** So many messages come at once: whatever the moment of the kill, one of them is in the middle of its way. */
  const AT_ONCE = 8;

  it("each command is answered once, whatever the moment of the kill, also by a library that brings it once", async () => {
    const { shop, server, env } = await libraryScene();
    let gateway = await startGatewayProcess(shop, env);
    const all: string[] = [];
    for (const [round, pause] of MOMENTS.entries()) {
      // The name of an artifact is said back, so the answer of each message can be told from the others.
      const names = Array.from({ length: AT_ONCE }, (_, n) => `part-${round}-${n}-end`);
      all.push(...names);
      for (const name of names) server.receive(`rollback ${name}`);
      // The last message is on the disk, or further on its way: from here on the program alone has to keep them.
      const last = names.at(-1) ?? "";
      await expect
        .poll(async () => (await isOnDisk(shop, last)) || sentWith(server, last) > 0, {
          interval: 1,
          timeout: 30_000,
        })
        .toBe(true);
      await new Promise((done) => setTimeout(done, pause));
      await gateway.kill();
      gateway = await startGatewayProcess(shop, env);
      await expect
        .poll(() => names.filter((name) => sentWith(server, name) > 0), { timeout: 30_000 })
        .toEqual(names);
    }
    server.receive("/help");
    await expect.poll(() => sentWith(server, HELP), { timeout: 30_000 }).toBe(1);
    expect(all.filter((name) => sentWith(server, name) !== 1)).toEqual([]);
    await gateway.stop();
  });
});

describe("a message of the owner, on the library, which brings it only once", () => {
  it("a message that waits for its minute is still answered after a kill", async () => {
    const { shop, server, env } = await libraryScene();
    const first = await startGatewayProcess(shop, env);
    // The thirty replies of the minute, and one message more: it waits in the gateway when that is killed.
    for (let n = 0; n < 30; n += 1) server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(30);
    server.receive("/help");
    await new Promise((done) => setTimeout(done, 1_500));
    expect(sentWith(server, HELP)).toBe(0);
    await first.kill();
    const second = await startGatewayProcess(shop, env);
    await expect.poll(() => sentWith(server, HELP), { timeout: 30_000 }).toBe(1);
    expect(sentWith(server, STATUS)).toBe(30);
    await second.stop();
  });

  it("a message that came while no gateway ran is answered when it runs again", async () => {
    const { shop, server, env } = await libraryScene();
    const first = await startGatewayProcess(shop, env);
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    await first.stop();
    server.receive("/help");
    const second = await startGatewayProcess(shop, env);
    await expect.poll(() => sentWith(server, HELP), { timeout: 30_000 }).toBe(1);
    expect(sentWith(server, STATUS)).toBe(1);
    await second.stop();
  });
});
