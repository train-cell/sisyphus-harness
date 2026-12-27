/**
 * An answer that is sent as a sound only, when the channel does not confirm the sound, and when the gateway is killed around it (plan §13
 * function 2; R89). Each case starts the real `gateway` process on a real kernel and a fake channel that stands in for the outside. A kill is
 * a real SIGKILL and the restart a new process on the same home. The answer must reach the owner once, as a sound, and never as text too.
 */
import { resolve } from "node:path";
import { VOICE_FLAGS } from "@harness/gateways";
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
/** stands in: the speech program that the owner installs (python/harness_voice); it says the words it is given. */
const SPEECH_STAND_IN = resolve(
  import.meta.dirname,
  "../../gateways/test/support/speech-stand-in.mjs",
);

/** A text that the owner types in the owner's own chat. */
const ownerTextFrom = (text: string) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: `WA-${Math.random().toString(36).slice(2)}`,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-25T07:00:00Z",
});

/** The gateway's environment: the fake channel, the numbers and the speech program of the owner. */
const envFor = (channel: FakeChannel) => ({
  APP_GATEWAY_MODE: "mock",
  APP_WHATSAPP_MOCK_URL: channel.url,
  APP_VOICE_PROGRAM: JSON.stringify({
    command: [process.execPath, SPEECH_STAND_IN],
    env: { STAND_IN_MODE: "hear", STAND_IN_TEXT: "/status", STAND_IN_LANGUAGE: "en" },
  }),
  ...NUMBERS,
});

/** A workshop in which the owner's chat is in audio mode, and the free answer is the words of the scene. */
async function audioScene() {
  const shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Καλημέρα σου."))]);
  await setWhatsApp(shop.at.owner, true);
  // The voice switches of the owner: the speech program hears and speaks.
  for (const flag of [VOICE_FLAGS.hear, VOICE_FLAGS.speak]) {
    await shop.at.owner.call("flags.set", {
      flag_id: flag.flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
  }
  return shop;
}

/** How many replies of the channel still wait in the outbox. An answer that was confirmed is closed, so it does not wait. */
async function waitingReplies(shop: Workshop): Promise<number> {
  const rows = (await shop.at.system.call("ledger.outbox_pending", {
    target: "gateway/whatsapp",
    limit: 50,
  })) as unknown as unknown[];
  return rows.length;
}

/** The owner asks for audio, then asks a question: the answer to the question is the one that is checked. */
async function askInAudio(channel: FakeChannel, env: Record<string, string>, shop: Workshop) {
  const gateway = await startGatewayProcess(shop, env);
  await gateway.first;
  channel.push(ownerTextFrom("/voice audio"));
  await expect.poll(() => channel.arrived().length, { timeout: 60_000 }).toBeGreaterThan(0);
  return gateway;
}

describe("an answer sent as a sound only, when the channel does not confirm it or the gateway is killed", () => {
  it("a sound whose confirmation is lost is not sent again as text: the owner gets one sound", async () => {
    const channel = await startFakeChannel();
    const shop = await audioScene();
    try {
      const gateway = await askInAudio(channel, envFor(channel), shop);
      const texts = channel.arrived().length;
      // stands in: the channel receives the sound, and its answer is lost on the way back.
      channel.soundScript(["answer-lost"]);
      channel.push(ownerTextFrom("πες μου κάτι"));
      await expect.poll(() => channel.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 8_000));
      expect(channel.sounds().length).toBe(1);
      expect(channel.arrived().length).toBe(texts);
      expect(await waitingReplies(shop)).toBe(0);
      await gateway.stop();
    } finally {
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });

  it("a sound that never arrives is sent once, as a sound, when the channel says it is not there", async () => {
    const channel = await startFakeChannel();
    const shop = await audioScene();
    try {
      const gateway = await askInAudio(channel, envFor(channel), shop);
      const texts = channel.arrived().length;
      // stands in: the first sound is lost on the way, so the channel never has it.
      channel.soundScript(["lost"]);
      channel.push(ownerTextFrom("πες μου κάτι"));
      await expect.poll(() => channel.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 8_000));
      expect(channel.sounds().length).toBe(1);
      expect(channel.arrived().length).toBe(texts);
      expect(await waitingReplies(shop)).toBe(0);
      await gateway.stop();
    } finally {
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });

  it("a gateway killed while its sound is in flight sends the sound once after the restart, and no text", async () => {
    const channel = await startFakeChannel();
    const shop = await audioScene();
    try {
      const env = envFor(channel);
      const first = await askInAudio(channel, env, shop);
      const texts = channel.arrived().length;
      // stands in: the channel takes the sound and never answers, so the gateway is killed while it waits.
      channel.soundScript(["hang"]);
      channel.push(ownerTextFrom("πες μου κάτι"));
      await expect.poll(() => channel.soundsSeen(), { timeout: 90_000 }).toBeGreaterThan(0);
      await first.kill();
      const second = await startGatewayProcess(shop, env);
      await second.first;
      await expect.poll(() => channel.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 8_000));
      expect(channel.sounds().length).toBe(1);
      expect(channel.arrived().length).toBe(texts);
      expect(await waitingReplies(shop)).toBe(0);
      await second.stop();
    } finally {
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });

  it("a gateway killed after its sound arrived without a confirmation does not send the sound again after the restart", async () => {
    const channel = await startFakeChannel();
    const shop = await audioScene();
    try {
      const env = envFor(channel);
      const first = await askInAudio(channel, env, shop);
      const texts = channel.arrived().length;
      channel.soundScript(["answer-lost"]);
      channel.push(ownerTextFrom("πες μου κάτι"));
      await expect.poll(() => channel.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 2_000));
      await first.kill();
      const second = await startGatewayProcess(shop, env);
      await second.first;
      await new Promise((done) => setTimeout(done, 8_000));
      expect(channel.sounds().length).toBe(1);
      expect(channel.arrived().length).toBe(texts);
      expect(await waitingReplies(shop)).toBe(0);
      await second.stop();
    } finally {
      await channel.close();
      await shop.close();
      await closeReplays();
    }
  });
});
