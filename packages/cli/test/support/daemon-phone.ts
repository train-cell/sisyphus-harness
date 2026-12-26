/**
 * A home whose owner has the WhatsApp channel on and gets the alerts there: a workshop, the played channel, and the lasting program that starts the
 * real `gateway` program for it. Nothing else is in this home: no run is open, so the night may begin.
 * stands in: the servers of WhatsApp, by the played transport and the fake channel, because no test may reach the real ones.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { subscribeAlerts } from "../../../gateways/src/whatsapp/subscription.ts";
import { type FakeChannel, startFakeChannel } from "../../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type DaemonProcess, isGone, programsOf, startDaemon } from "./daemon-process.ts";
import { Workshop } from "./workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const MONTH_MS = 30 * 24 * 3_600_000;

export class DaemonPhone {
  readonly shop: Workshop;
  readonly channel: FakeChannel;

  private constructor(shop: Workshop, channel: FakeChannel) {
    this.shop = shop;
    this.channel = channel;
  }

  static async open(): Promise<DaemonPhone> {
    const shop = await Workshop.open();
    // The gateway works in a real project folder with one commit.
    await shop.scene([says(text("Γεια σου."))]);
    const channel = await startFakeChannel();
    onTestFinished(async () => {
      await channel.close();
      await shop.close();
      await closeReplays();
    });
    await setWhatsApp(shop.at.owner, true);
    subscribeAlerts(shop.at.home, OWNER, new Date(Date.now() + MONTH_MS).toISOString());
    // The owner's own file says to which numbers alerts may go at all.
    const file = join(shop.at.home, "gateways", "whatsapp", "owner.json");
    const subscriptions = { destinations: [OWNER], max_days: 30 };
    writeFileSync(file, JSON.stringify({ subscriptions }));
    chmodSync(file, 0o600);
    return new DaemonPhone(shop, channel);
  }

  /** The lasting program of this home. A channel that ends is started again soon. */
  start(...words: string[]): Promise<DaemonProcess> {
    const env = {
      ...this.shop.env,
      ...{ APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: this.channel.url },
      ...{ APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT, LANG: "el_GR.UTF-8" },
    };
    return startDaemon(env, ["--channel-first-ms", "200", ...words]);
  }

  /**
   * Kills the program at the end of a test, and waits for its channel, which then ends by itself. A channel that is still at its beginning would start
   * a kernel of its own for this home, which nobody could remove then.
   */
  async ends(daemon: DaemonProcess): Promise<void> {
    const channels = programsOf(daemon, "bin.ts gateway");
    await daemon.kill();
    for (const pid of channels) await isGone(pid);
  }

  /** The messages with these words that have come to the phone, in order. */
  came(words: string): string[] {
    return this.channel
      .arrived()
      .map(({ text: said }) => said)
      .filter((said) => said.includes(words));
  }
}
