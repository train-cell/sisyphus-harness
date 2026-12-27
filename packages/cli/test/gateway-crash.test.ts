/**
 * The owner's reminder, when the gateway is killed between the save and the take of the answer, and when a yes comes twice (plan §13
 * function 5; R87). Each case starts the real `gateway` process on a real kernel and a fake channel that stands in for the outside. A kill is
 * a real SIGKILL; the restart is a new process on the same home. The saved jobs are counted in the kernel, the answers at the channel.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
const OWNER_ID = `${OWNER}@s.whatsapp.net`;

/** A message of the owner in the owner's own chat. A message ID is given when a copy of the same message is meant. */
const from = (text: string, id = `WA-${Math.random().toString(36).slice(2)}`) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: id,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-25T07:00:00Z",
});

/** How many saved jobs of the kernel have this name. A reminder that was saved twice is two. */
async function jobsNamed(shop: Workshop, name: string): Promise<number> {
  const page = (await shop.at.system.call("cron.list", {
    limit: 100,
    cursor: null,
  })) as unknown as {
    items: { name: string }[];
  };
  return page.items.filter((job) => job.name.includes(name)).length;
}

/** The reminders file of the gateway, in the folder of its channel. */
const remindersFile = (shop: Workshop): string =>
  join(shop.at.home, "gateways", "whatsapp", "reminders.json");

/** What the reminders file of the gateway holds now: the answers that wait for a yes, and the jobs that were saved. */
function stateOf(shop: Workshop): { pending: number; saved: number } {
  const book = JSON.parse(readFileSync(remindersFile(shop), "utf8")) as {
    pending: unknown[];
    saved: unknown[];
  };
  return { pending: book.pending.length, saved: book.saved.length };
}

/** The replies of the channel that have these words. */
const repliesWith = (channel: FakeChannel, words: string): number =>
  channel.arrived().filter((message) => message.text.includes(words)).length;

/** A workshop with its project and the WhatsApp channel switched on, and the gateway's environment for the fake channel. */
async function reminderScene(channel: FakeChannel) {
  const shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Γεια σου."))]);
  await setWhatsApp(shop.at.owner, true);
  const env = { APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: channel.url, ...NUMBERS };
  return { shop, env };
}

describe("a reminder, when the gateway is killed or the yes comes twice", () => {
  it("a yes killed between its save and its take gives one reminder and one answer, when the same yes comes after the restart", async () => {
    const channel = await startFakeChannel();
    const { shop, env } = await reminderScene(channel);
    // stands in: a folder where the reminders file is written, so that the write after the save fails. The save is then done in the kernel
    // and the pending entry is still in the file: the state between the save and the take, held until the real SIGKILL below.
    const blocker = `${remindersFile(shop)}.tmp`;
    try {
      const first = await startGatewayProcess(shop, env);
      await first.first;
      channel.push(from("remind me tomorrow at 9 to call mum"));
      await expect
        .poll(() => repliesWith(channel, "I understood"), { timeout: 60_000 })
        .toBeGreaterThan(0);
      mkdirSync(blocker);
      const yes = from("yes", "WA-yes-killed");
      channel.push(yes);
      await expect.poll(() => jobsNamed(shop, "call mum"), { timeout: 60_000 }).toBe(1);
      // The yes is not taken yet: the file still has the waiting answer and no saved job.
      expect(stateOf(shop)).toEqual({ pending: 1, saved: 0 });
      await first.kill();
      rmSync(blocker, { recursive: true, force: true });
      const second = await startGatewayProcess(shop, env);
      await second.first;
      channel.push(yes);
      await expect.poll(() => repliesWith(channel, "Kept"), { timeout: 60_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 2_000));
      expect(await jobsNamed(shop, "call mum")).toBe(1);
      expect(repliesWith(channel, "Kept")).toBe(1);
      expect(stateOf(shop)).toEqual({ pending: 0, saved: 1 });
      await second.stop();
    } finally {
      rmSync(blocker, { recursive: true, force: true });
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });

  it("two copies of a yes that come while its save runs give one reminder and one answer", async () => {
    const channel = await startFakeChannel();
    const { shop, env } = await reminderScene(channel);
    try {
      const gateway = await startGatewayProcess(shop, env);
      await gateway.first;
      channel.push(from("remind me tomorrow at 9 to call dad"));
      await expect
        .poll(() => repliesWith(channel, "I understood"), { timeout: 60_000 })
        .toBeGreaterThan(0);
      // Both copies come in one poll, so the second one meets the save of the first.
      const yes = from("yes", "WA-yes-twice");
      channel.push(yes);
      channel.push(yes);
      await expect.poll(() => repliesWith(channel, "Kept"), { timeout: 60_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 2_000));
      expect(await jobsNamed(shop, "call dad")).toBe(1);
      expect(repliesWith(channel, "Kept")).toBe(1);
      await gateway.stop();
    } finally {
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });
});
