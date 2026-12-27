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
import { Lease } from "../../src/core/lease.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { ALERT_TARGET } from "../../src/whatsapp/alerts.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { subscribeAlerts } from "../../src/whatsapp/subscription.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { makeCard } from "./cards.ts";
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
    answer: () => Promise<string>;
    projects: () => Promise<{ project_id: string; name: string }[]>;
    subscriptions: { destinations: string[]; max_days: number };
  }> = {},
) {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: over.env ?? { APP_GATEWAY_MODE: "mock" },
    clock,
    url: over.url ?? channel.url,
    transport: playedTransport(over.url ?? channel.url),
    account: ASSISTANT,
    ownerChat: CHAT,
    rules: over.rules ?? RULES,
    answer: over.answer ?? (async () => "unused"),
    ...(over.projects === undefined ? {} : { projects: over.projects }),
    ...(over.subscriptions === undefined ? {} : { subscriptions: over.subscriptions }),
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
/** Waits for the answer to the last command. The answers come in order, so an answer to an earlier message would not end the wait. */
const markerAnswered = () =>
  expect
    .poll(() => arrivedTexts().some((text) => text.includes(say("no_models", "en"))), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(true);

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
    await markerAnswered();
    expect(arrivedKeys()).toEqual([expect.stringMatching(/^hx-/)]);
  });

  it("an echo of the harness is not answered, by its ID and by its marker", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(owner("/status", { message_id: "hx-r-1" }));
    channel.push(owner(`${REPLY_PREFIX}/status`));
    channel.push(owner(MARKER));
    await markerAnswered();
    expect(channel.arrived()).toHaveLength(1);
  });

  it("an unknown sender is counted as one refusal, with no name and no word of the sender", async () => {
    const events: GatewayEvent[] = [];
    await setWhatsApp(home.owner, true);
    await start({ note: (event) => events.push(event) });
    const stranger = "15555550200@s.whatsapp.net";
    channel.push(owner("/status", { sender_id: stranger, chat_id: stranger }));
    channel.push(owner(MARKER));
    await arrivals(1);
    await expect
      .poll(() => events.filter((event) => event.what === "message_refused").length, {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(1);
    const noted = JSON.stringify(events);
    expect(noted).not.toContain("15555550200");
    expect(noted).not.toContain("/status");
  });

  it("a voice note with an ID of the harness is not answered, and the sound is not heard", async () => {
    await setWhatsApp(home.owner, true);
    await start();
    channel.push(owner("", { kind: "voice", message_id: "hx-r-1", media_ref: "audio-1" }));
    channel.push(owner(MARKER));
    await markerAnswered();
    expect(channel.arrived()).toHaveLength(1);
  });

  it("a long answer goes out in parts that WhatsApp takes, and no word of it is lost", async () => {
    const long = "Ο καιρός είναι ωραίος σήμερα και η δουλειά προχωρά καλά. ".repeat(120);
    const words = (text: string): string[] =>
      text
        .replace(REPLY_PREFIX, "")
        .split(/\s+/u)
        .filter((word) => word.length > 0);
    await setWhatsApp(home.owner, true);
    await start({
      answer: async () => long,
      projects: async () => [{ project_id: "harness", name: "harness" }],
    });
    channel.push(owner("#harness γράψε κάτι μεγάλο"));
    await expect
      .poll(() => channel.arrived().flatMap((item) => words(item.text)).length, {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(words(long).length);
    expect(channel.arrived().length).toBeGreaterThan(1);
    for (const item of channel.arrived()) expect(item.text.length).toBeLessThanOrEqual(4000);
    expect(channel.arrived().flatMap((item) => words(item.text))).toEqual(words(long));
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
    await markerAnswered();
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

  it("the limit of the minute counts the replies of the channel and of the core together", async () => {
    await setWhatsApp(home.owner, true);
    await start({
      rules: { ...RULES, max_replies_per_minute: 3 },
      answer: async () => "from a run",
      projects: async () => [{ project_id: "demo", name: "demo" }],
    });
    for (const text of [MARKER, "one", "/status", "two", MARKER, "three"])
      channel.push(owner(text));
    await arrivals(3);
    await new Promise((done) => setTimeout(done, 1_500));
    expect(channel.arrived()).toHaveLength(3);
    clock.advance(60_000);
    await arrivals(6);
    expect(arrivedTexts().filter((text) => text.includes("from a run"))).toHaveLength(3);
  });

  it("while another program works for the channel, this one makes no card and sends no alert", async () => {
    await setWhatsApp(home.owner, true);
    subscribeAlerts(home.home, "15555550100", "2027-01-31T00:00:00Z");
    const other = new Lease({ kernel: home.system, channel: "whatsapp", owner: "another program" });
    expect(await other.take()).not.toBeNull();
    await start({ subscriptions: { destinations: ["15555550100"], max_days: 60 } });
    await makeCard(home);
    await home.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "alert-1",
      payload: { text: "an alert" },
      next_retry_utc: clock.now().toISOString(),
    });
    await new Promise((done) => setTimeout(done, 2_500));
    expect(await pending()).toEqual([]);
    await other.release();
    await arrivals(2);
    expect(arrivedTexts().join("\n")).toMatch(/SIS-1[\s\S]*an alert|an alert[\s\S]*SIS-1/u);
  });
});
