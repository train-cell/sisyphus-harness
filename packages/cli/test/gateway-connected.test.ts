/**
 * The ports of the WhatsApp channel, connected by the `gateway` command itself (plan §13, function 3; the review of §13). Each test starts
 * the program as a process with a played transport on this computer and the real kernel, and gives it nothing else: a port that the
 * command does not connect shows here as nothing happening.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, SETTING, settingOf } from "./support/changes.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
const CHANGE = "cand-connected";

let shop: Workshop;
let channel: FakeChannel;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  // A project folder of its own: the gateway starts in one.
  await shop.scene([says(text("Γεια σου."))]);
  // stands in: the WhatsApp side of the channel, which only the owner may connect; it speaks the channel's own protocol on this computer.
  channel = await startFakeChannel();
});
afterAll(async () => {
  await channel.close();
  await shop.close();
  await closeReplays();
});

describe("the ports of the channel, from the gateway command", () => {
  it("the review port is connected: a change that waits for the owner gets its card from the gateway", async () => {
    // A change of the harness that waits for the owner, in the real kernel: proposed, accepted and shadowed, as the review tests make it.
    const changes = await Changes.in(shop);
    await changes.propose(CHANGE, SETTING, settingOf(0.6, 900));
    await changes.decide(CHANGE, "accept");
    await changes.step("promotion.start_shadow", CHANGE, projectId(shop.root));
    await setWhatsApp(shop.at.owner, true);
    const gateway = await startGatewayProcess(shop, {
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: channel.url,
      ...NUMBERS,
    });
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    // The card of the change goes to the owner's own chat, from the program and not from the test.
    await expect
      .poll(() => channel.arrived().some((message) => message.text.includes("SIS-")), {
        timeout: 30_000,
      })
      .toBe(true);
    await gateway.stop();
  });
});
