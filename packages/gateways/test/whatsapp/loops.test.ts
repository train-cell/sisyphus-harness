/**
 * Loops (plan §13, R34): two harnesses that answer each other, our own answer that comes back, a bot, and one sender who writes more than the
 * allowed number of times in a minute. None of them gets an answer that goes on the loop. Each case runs the real channel with the real kernel,
 * except the bot case, which runs the socket layer on the stand-in of the library (stands in: the WhatsApp library, pending-live).
 */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { GatewayEvent } from "../../src/core/gateway.ts";
import type { InboundMessage } from "../../src/core/types.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { SocketTransport } from "../../src/whatsapp/socket.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { FakeSocket } from "./fake-socket.ts";
import { setWhatsApp } from "./support.ts";

const OWNER_ID = "15555550100@s.whatsapp.net";
const ASSISTANT = "15555550199";
const CHAT = "15555550100@s.whatsapp.net";
const BOT = "13135550002@bot";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 50,
};

let home: TestHome;
let channel: FakeChannel;
let clock: SimClock;
let running: WhatsAppChannel | undefined;
let seq = 0;
/** The texts that the model was asked, in order: the stand-in of the model (stands in: the model, an outside service). */
let asked: string[] = [];

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  clock = new SimClock("2026-12-25T07:00:00Z");
  seq = 0;
  asked = [];
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

async function start(rules: Record<string, unknown> = RULES, note?: (event: GatewayEvent) => void) {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: CHAT,
    rules,
    projects: async () => [{ project_id: "harness", name: "harness" }],
    // The answer names the project, so that an echo of it would route to the model again: that is the loop to stop.
    answer: async ({ text }) => {
      asked.push(text);
      return "#harness played";
    },
    note: note ?? (() => undefined),
    pauseMs: 20,
  });
}

/** A message from the owner's chat, as the channel brings it. `sender` says who wrote it. */
function fromOwner(text: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: CHAT,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

/** The question that comes last: the harness answers the oldest message of a chat first, so its answer says that all before it were handled. */
const LAST = "#harness what is the time?";
const arrivals = (count: number) =>
  expect.poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 }).toBe(count);

describe("loops", () => {
  it("two harnesses that answer each other: an answer of another harness is never handed to the model", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    // The other harness answers with its own prefix, again and again; each of these would be a question for the harness.
    for (let round = 0; round < 5; round += 1)
      channel.push(fromOwner(`${REPLY_PREFIX}#harness round ${round}`));
    channel.push(fromOwner(LAST));
    await expect.poll(() => asked.includes(LAST), { interval: 20, timeout: 30_000 }).toBe(true);
    expect(asked).toEqual([LAST]);
    await arrivals(1);
  });

  it("our own answer that comes back is never handed to the model, by its ID and by its prefix", async () => {
    // The account writes to its own chat. The allowlist lets that through (it refuses only what the account sends to others), so
    // only the echo rule can stop these messages.
    await setWhatsApp(home.owner, true);
    await start({ ...RULES, allowed_senders: ["+1 555 555 0100", "+1 555 555 0199"] });
    channel.push(fromOwner("#harness hello"));
    await arrivals(1);
    const ours = channel.arrived()[0]?.text ?? "";
    expect(ours.startsWith(REPLY_PREFIX)).toBe(true);
    channel.push(
      fromOwner(ours, { sender_id: ASSISTANT, chat_id: ASSISTANT, message_id: "hx-looped-1" }),
    );
    channel.push(
      fromOwner(ours, { sender_id: ASSISTANT, chat_id: ASSISTANT, message_id: "WA-looped-2" }),
    );
    channel.push(fromOwner(LAST));
    await expect.poll(() => asked.includes(LAST), { interval: 20, timeout: 30_000 }).toBe(true);
    expect(asked).toEqual(["#harness hello", LAST]);
    await arrivals(2);
  });

  it("a message of a bot is not answered: two bots writing to each other pass nothing on, and the owner's message does", async () => {
    const socket = new FakeSocket();
    const transport = new SocketTransport({
      socket,
      account: ASSISTANT,
      traits: { counts: "characters", most: 4000, settle_ms: 60_000 },
    });
    const handed: InboundMessage[] = [];
    transport.onMessage((message) => {
      handed.push(message);
    });
    await transport.connect();
    const fromBot = (id: string, to: string) => ({
      key: { remoteJid: to, id, fromMe: false, participant: BOT },
      messageTimestamp: 1798200000,
      message: { conversation: "hello, I am a bot" },
    });
    socket.receive(fromBot("BOT-1", CHAT));
    socket.receive(fromBot("BOT-2", "15555550101@s.whatsapp.net"));
    socket.receive({
      key: { remoteJid: OWNER_ID, id: "OWNER-1", fromMe: false },
      messageTimestamp: 1798200000,
      message: { conversation: "/status" },
    });
    // The owner's message comes last, so when it is handed on, the bots' messages before it were dropped too.
    await expect
      .poll(() => handed.some((message) => message.message_id === "OWNER-1"), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(handed.map((message) => message.message_id)).toEqual(["OWNER-1"]);
    await transport.close();
  });

  it("one sender who writes more than the allowed number of times in a minute gets that many answers; the rest wait for the next minute", async () => {
    await setWhatsApp(home.owner, true);
    const events: GatewayEvent[] = [];
    await start({ ...RULES, max_replies_per_minute: 2 }, (event) => events.push(event));
    for (const text of ["/status", "/models", "/status", "/models"]) channel.push(fromOwner(text));
    await expect
      .poll(() => events.some((event) => event.what === "limit_reached"), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    await arrivals(2);
    expect(channel.arrived()).toHaveLength(2);
    clock.advance(60_000);
    await arrivals(4);
    expect(channel.arrived()).toHaveLength(4);
  });
});
