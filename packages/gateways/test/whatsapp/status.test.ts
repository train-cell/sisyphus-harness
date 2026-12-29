/**
 * `/status`, `/models` and `/screenshot` from the owner's chat (plan §13, function 6, R6, R38). The answers are what the kernel says at the
 * time it is asked: the connections, the memory and the load of the machine, the disk, the sessions, the models that are set up, and the
 * approvals that wait. `/screenshot` is refused until the owner allows it (`screen.test.ts` has the rest). Real kernel and real channel; nothing of ours is mocked.
 */

import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  seq = 0;
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T10:00:00Z"),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer: async () => "a task was answered",
    projects: async () => [{ project_id: "harness", name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
  });
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

function from(text: string): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T10:00:00Z",
  };
}

const texts = (): string[] => channel.arrived().map((delivery) => delivery.text);

describe("status, models and screenshot from the chat", () => {
  it("/status tells the connections, the memory and the load, the disk, the sessions, the models and the approvals", async () => {
    channel.push(from("/status"));
    await expect
      .poll(() => texts().join("\n"))
      .toMatch(
        /Connections \d+ of \d+, memory free (\d+%|not measured), load (\d+\.\d{2}|not measured) per core, free disk .+, sessions 0, models set up 0, approvals waiting 0\./u,
      );
  });

  it("/status counts the sessions that the kernel keeps: a message that is answered is a session", async () => {
    channel.push(from("write the note"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}a task was answered`);
    channel.push(from("/status"));
    await expect.poll(() => texts().join("\n")).toContain("sessions 1, models set up 0");
  });

  it("/models says that no model is set up yet, in a new home", async () => {
    channel.push(from("/models"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("no_models", "en")}`);
  });

  it("/screenshot is refused until the owner allows it at the computer", async () => {
    channel.push(from("/screenshot"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}${say("screenshot_off", "en", { command: `${BRAND.command} gateway whatsapp allow-screenshots` })}`,
      );
  });
});
