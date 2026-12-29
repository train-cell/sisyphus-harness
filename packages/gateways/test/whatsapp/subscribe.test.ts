/**
 * The subscription to the alerts, asked for from the owner's chat (plan §13, R44). The owner sets the numbers and the most days when the
 * channel starts. Inside those limits the owner subscribes and unsubscribes from the chat: an alert of cron goes to the subscribed number,
 * and stops at once when the subscription is taken back. Outside them nothing is subscribed, and the answer says why. Real kernel, real
 * channel, real outbox, the simulated clock of cron; the alert is the one that cron writes for a paused job.
 */
import { Messages, SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { GatewayEvent } from "../../src/core/gateway.ts";
import { ALERT_TARGET } from "../../src/whatsapp/alerts.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import type { SubscriptionLimits } from "../../src/whatsapp/subscribe.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const OTHER_OWNER_DEVICE = "15555550101@s.whatsapp.net";
const LISTED = "15555550101";
const NOT_LISTED = "15555550102";
const RULES = {
  allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const LIMITS: SubscriptionLimits = { destinations: [LISTED], max_days: 3 };

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let events: GatewayEvent[];
let seq = 0;
let alerts = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  clock = new SimClock("2026-12-25T10:00:00Z");
  events = [];
  seq = 0;
  alerts = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

async function start(subscriptions: SubscriptionLimits | undefined): Promise<void> {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    timezone: "Europe/Athens",
    answer: async () => "unused",
    ...(subscriptions === undefined ? {} : { subscriptions }),
    note: (event) => {
      events.push(event);
    },
    pauseMs: 20,
  });
}

function from(text: string, sender = OWNER_ID): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: sender,
    chat_id: sender,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T10:00:00Z",
  };
}

/** cron writes the message of a job that it has paused: an urgent one, which goes at once. */
async function urgentAlert(): Promise<void> {
  alerts += 1;
  const paused = {
    job_id: "job-1",
    name: "χάπια",
    delivery_channel: ALERT_TARGET,
    consecutive_failures: 5,
  } as unknown as Parameters<Messages["paused"]>[0];
  await new Messages(home.system.call.bind(home.system), clock).paused(paused, {
    exec_id: `exec-${alerts}`,
  } as Parameters<Messages["paused"]>[1]);
}

const texts = (): string[] => channel.arrived().map((delivery) => delivery.text);
const deliveredTo = (chat: string): string[] =>
  channel
    .arrived()
    .filter((delivery) => delivery.chat_id === chat)
    .map((delivery) => delivery.text);
const refusedAlerts = (): number =>
  events.filter((event) => event.what === "message_refused").length;

describe("subscription to the alerts", () => {
  it("the owner subscribes a listed number for some days; an urgent alert goes there at once, and unsubscribing stops it", async () => {
    await start(LIMITS);
    channel.push(from(`/subscribe ${LISTED} 2`));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}${say("subscribe_done", "en", { destination: LISTED, until: "2026-12-27 12:00" })}`,
      );
    await urgentAlert();
    await expect.poll(() => deliveredTo(LISTED).length).toBe(1);
    expect(deliveredTo(LISTED)[0]).toContain("«Συνέχεια»");

    channel.push(from("/unsubscribe"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("unsubscribe_done", "en")}`);
    await urgentAlert();
    await expect.poll(() => refusedAlerts()).toBe(1);
    expect(deliveredTo(LISTED)).toHaveLength(1);
  });

  it("a number that the owner has not listed, or more days than the owner allows, is refused, and nothing is subscribed", async () => {
    await start(LIMITS);
    channel.push(from(`/subscribe ${NOT_LISTED} 1`));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}${say("subscribe_destination", "en")}`);
    channel.push(from(`/subscribe ${LISTED} 4`));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}${say("subscribe_days", "en", { max: "3" })}`);
    channel.push(from(`/subscribe ${LISTED} 0`));
    await expect.poll(() => texts().filter((text) => text.includes("from 1 to 3")).length).toBe(2);
    await urgentAlert();
    await expect.poll(() => refusedAlerts()).toBe(1);
    expect(deliveredTo(LISTED)).toEqual([]);
    expect(deliveredTo(NOT_LISTED)).toEqual([]);
  });

  it("when the owner has set no limits, nothing is subscribed", async () => {
    await start(undefined);
    channel.push(from(`/subscribe ${LISTED} 1`));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("subscribe_off", "en")}`);
  });

  it("only the owner's own chat subscribes: another allowed sender is told that it is for the owner", async () => {
    await start(LIMITS);
    channel.push(from(`/subscribe ${LISTED} 1`, OTHER_OWNER_DEVICE));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("refused_owner_only", "en")}`);
    await urgentAlert();
    await expect.poll(() => refusedAlerts()).toBe(1);
    // The refusal itself is an answer to the other device, and its chat is that number: no alert went there.
    expect(deliveredTo(LISTED).filter((text) => text.includes("«Συνέχεια»"))).toEqual([]);
  });

  it("a number that the owner takes out of the file gets nothing more after the next start", async () => {
    await start(LIMITS);
    channel.push(from(`/subscribe ${LISTED} 2`));
    await expect
      .poll(() => texts().some((text) => text.includes("Alerts go to")), { timeout: 30_000 })
      .toBe(true);
    await running?.close();
    await start({ destinations: [], max_days: 3 });
    await urgentAlert();
    await expect.poll(() => refusedAlerts()).toBe(1);
    expect(deliveredTo(LISTED)).toEqual([]);
  });

  it("the owner's reminder does not go to the other number that gets the alerts", async () => {
    await start(LIMITS);
    channel.push(from(`/subscribe ${LISTED} 3`));
    channel.push(from("remind me tomorrow at 9 to see the doctor"));
    await expect
      .poll(() => texts().some((text) => text.includes("I understood")), { timeout: 30_000 })
      .toBe(true);
    channel.push(from("yes"));
    await expect
      .poll(() => texts().some((text) => text.includes("Kept.")), { timeout: 30_000 })
      .toBe(true);
    const { items } = (await home.system.call("cron.list", { limit: 10, cursor: null })) as {
      items: readonly { job_id: string; name: string }[];
    };
    const reminder = items.find(({ name }) => name.includes("see the doctor"));
    // The words of cron when the job is due, as `Messages.result` writes them.
    await home.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "cron-exec-1",
      payload: { kind: "cron_result", job_id: reminder?.job_id ?? "", text: "see the doctor" },
      next_retry_utc: clock.now().toISOString(),
    });
    // It comes to the chat in which the owner has asked for it: once in the offer, and once as the reminder.
    await expect
      .poll(() => texts().filter((text) => text.endsWith("see the doctor")), { timeout: 30_000 })
      .toHaveLength(1);
    expect(refusedAlerts()).toBe(0);
    expect(deliveredTo(LISTED)).toEqual([]);
  });
});
