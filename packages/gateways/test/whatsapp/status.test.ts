/**
 * `/status`, `/models` and `/screenshot` from the owner's chat (plan §13, function 6, R6, R38). The answers are what the kernel says at the
 * time it is asked: the connections, the memory and the load of the machine, the disk, the sessions, the models that are set up, and the
 * approvals that wait. `/screenshot` is refused until the owner allows it (`screen.test.ts` has the rest). Real kernel and real channel; nothing of ours is mocked.
 */

import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { ModelCall } from "../../src/whatsapp/answer.ts";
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
/** stands in: the record of the calls, which the program reads from the spans of the runs (`packages/cli/test/gateway-models.test.ts`). */
let calls: readonly ModelCall[] | null = [];

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  seq = 0;
  calls = [];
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
    calls: async () => calls,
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

  it("/models tells how fast each model was at its last call of the day, and when that was", async () => {
    const at = (time: string) => Date.parse(`2026-12-25T${time}Z`);
    calls = [
      { model_id: "qwen-small", ended_ms: at("09:48:10"), tokens_per_second: 41.27 },
      { model_id: "big-one", ended_ms: at("06:30:00"), tokens_per_second: null },
      { model_id: "slow-one", ended_ms: at("08:59:00"), tokens_per_second: 3.14 },
      { model_id: "a-minute", ended_ms: at("09:59:00"), tokens_per_second: 9.96 },
      { model_id: "fast-one", ended_ms: at("10:00:01"), tokens_per_second: 128.4 },
    ];
    channel.push(from("/models"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}No model is set up yet.\nSpeed in the last 24 hours, at the last call of each: qwen-small 41 tokens a second (11 min ago), big-one not measured (3 h ago), slow-one 3.1 tokens a second (1 h ago), a-minute 10 tokens a second (1 min ago), fast-one 128 tokens a second (just now).`,
      );
    channel.push(from("/μοντέλα"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}Δεν έχει ρυθμιστεί ακόμη μοντέλο.\nΤαχύτητα το τελευταίο 24ωρο, στην τελευταία κλήση του καθενός: qwen-small 41 tokens το δευτερόλεπτο (πριν από 11 λεπτά), big-one δεν μετρήθηκε (πριν από 3 ώρες), slow-one 3,1 tokens το δευτερόλεπτο (πριν από μία ώρα), a-minute 10 tokens το δευτερόλεπτο (πριν από ένα λεπτό), fast-one 128 tokens το δευτερόλεπτο (μόλις τώρα).`,
      );
  });

  it("/models says that the speeds are not read yet, and does not call a model slow or unused then", async () => {
    calls = null;
    channel.push(from("/models"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}No model is set up yet.\nThe speeds are still being read. Ask again in a minute.`,
      );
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
