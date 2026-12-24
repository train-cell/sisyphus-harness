/**
 * The WhatsApp channel, started as the program starts it: a real kernel in a home of its own, the real outbox, and the fake channel on
 * loopback as the stand-in for the WhatsApp side. stands in: the WhatsApp servers, which no test may reach. The fake channel speaks the
 * mock protocol of the core, not WhatsApp's own protocol. The global egress guard of the test run fails any connection that leaves.
 */
import { existsSync } from "node:fs";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { GatewayEvent } from "../../src/core/gateway.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { pluginFolder, setWhatsApp } from "./support.ts";

const OWNER = "+1 555 555 0100";
const OWNER_ID = "15555550100@s.whatsapp.net";
const ASSISTANT = "15555550199";
const CHAT = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: [OWNER],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 50,
};

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let seq = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  clock = new SimClock("2026-12-25T07:00:00Z");
  seq = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

/** The channel as the program starts it, in the mock mode and with the owner's rules. */
async function start(
  over: Partial<{
    rules: Record<string, unknown>;
    env: Record<string, string>;
    url: string;
    note: (event: GatewayEvent) => void;
  }> = {},
) {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: over.env ?? { APP_GATEWAY_MODE: "mock" },
    clock,
    url: over.url ?? channel.url,
    account: ASSISTANT,
    ownerChat: CHAT,
    rules: over.rules ?? RULES,
    answer: async () => "unused",
    note: over.note ?? (() => undefined),
    pauseMs: 20,
  });
  return running;
}

/** One message from the owner's chat, as the channel brings it. */
function owner(text: string, over: Record<string, unknown> = {}): Record<string, unknown> {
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

/** Messages come in order, so the answer to a last command that is given after the others says that they were all seen. */
const MARKER = "/models";
const arrivedKeys = (): string[] => channel.arrived().map((item) => item.key);
const arrivedTexts = (): string[] => channel.arrived().map((item) => item.text);
/** Waits for a state: the number of arrivals. A generous limit, because a busy computer is slow. */
const arrivals = (count: number) =>
  expect.poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 }).toBe(count);
const pending = () => waitingRows(home.system, "gateway/whatsapp");

describe("channel", () => {
  it("off in a fresh home, the start is refused and no folder of the plugin is made", async () => {
    await expect(start()).rejects.toMatchObject({ code: "ERR_WHATSAPP_OFF" });
    expect(existsSync(pluginFolder(home.home))).toBe(false);
  });

  it("only the mock mode starts, and only a loopback channel is spoken to", async () => {
    await setWhatsApp(home.owner, true);
    await expect(start({ env: { APP_GATEWAY_MODE: "live" } })).rejects.toMatchObject({
      code: "ERR_GATEWAY_MODE",
    });
    await expect(start({ url: "https://wa.example.com" })).rejects.toMatchObject({
      code: "ERR_MOCK_EXTERNAL",
    });
  });

  it("an owner's command is answered once, every part carries the own marker, and the answer is in the outbox", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(owner(MARKER));
    await arrivals(1);
    expect(arrivedTexts()[0]?.startsWith(REPLY_PREFIX)).toBe(true);
    expect(arrivedKeys()[0]?.startsWith("hx-")).toBe(true);
    await expect
      .poll(async () => (await pending()).length, { interval: 20, timeout: 30_000 })
      .toBe(0);
  });

  it("an unknown sender gets no answer", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(owner("/status", { sender_id: "15555550200@s.whatsapp.net" }));
    channel.push(owner(MARKER));
    await arrivals(1);
    expect(arrivedKeys()).toEqual([expect.stringMatching(/^hx-/)]);
  });

  it("an echo of the harness is not answered, by its ID and by its marker", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(owner("/status", { message_id: "hx-r-1" }));
    channel.push(owner(`${REPLY_PREFIX}/status`));
    channel.push(owner(MARKER));
    await arrivals(1);
    expect(channel.arrived()).toHaveLength(1);
  });

  it("a message that comes twice is answered once", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    const first = owner("/status", { message_id: "WA-dup" });
    channel.push(first);
    channel.push(first);
    channel.push(owner(MARKER));
    // One answer to the copies, and one to the marker: a second copy of the answer would be a third arrival.
    await arrivals(2);
    expect(channel.arrived()).toHaveLength(2);
  });

  it("a message in a group is not answered unless the group is opted in", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(
      owner("@assistant /status", { chat_kind: "group", chat_id: "120363000000000000@g.us" }),
    );
    channel.push(owner(MARKER));
    await arrivals(1);
    expect(channel.arrived()).toHaveLength(1);
  });

  it("replies per minute are limited: the message waits, nothing is lost, and it is answered in the next minute", async () => {
    await setWhatsApp(home.owner, true);
    const events: GatewayEvent[] = [];
    await start({
      rules: { ...RULES, max_replies_per_minute: 1 },
      note: (event) => events.push(event),
    });
    channel.push(owner(MARKER));
    channel.push(owner("/status"));
    await expect
      .poll(() => events.some((event) => event.what === "limit_reached"), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    await arrivals(1);
    expect(channel.arrived()).toHaveLength(1);
    clock.advance(60_000);
    await arrivals(2);
    expect(channel.arrived()).toHaveLength(2);
  });
});
