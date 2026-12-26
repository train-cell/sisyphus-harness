/**
 * Every message of the owner is answered once: none is lost and none is answered twice, wherever the gateway is killed (plan §13, M6.4 brief;
 * R93). Each case starts the real `gateway` process on a real kernel. A kill is a real SIGKILL, and the restart is a new process on the same
 * home. The played channel brings all its messages again after a restart, as a channel may.
 */
import { describe, expect, it, onTestFinished } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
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
