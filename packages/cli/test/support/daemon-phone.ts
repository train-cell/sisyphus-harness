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
import { type DaemonProcess, endWithChannels, startDaemon } from "./daemon-process.ts";
import { OWNER, OwnerChat } from "./owner-chat.ts";
import { Workshop } from "./workshop.ts";

const MONTH_MS = 30 * 24 * 3_600_000;
/** The zone of the owner, whatever the one of this computer is. */
const ZONE = "UTC";

export class DaemonPhone extends OwnerChat {
  readonly shop: Workshop;

  private constructor(shop: Workshop, channel: FakeChannel) {
    super(channel);
    this.shop = shop;
  }

  static async open(options?: Parameters<typeof Workshop.open>[0]): Promise<DaemonPhone> {
    const shop = await Workshop.open(options);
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
    // The owner's own file says to which numbers alerts may go at all, and in which zone the owner lives.
    const file = join(shop.at.home, "gateways", "whatsapp", "owner.json");
    const subscriptions = { destinations: [OWNER], max_days: 30 };
    writeFileSync(file, JSON.stringify({ subscriptions, timezone: ZONE }));
    chmodSync(file, 0o600);
    return new DaemonPhone(shop, channel);
  }

  /** The lasting program of this home. A channel that ends is started again soon. */
  start(...words: string[]): Promise<DaemonProcess> {
    return this.startBehind([], ...words);
  }

  /** The same behind something, such as a wall: `behind` are the words that go before the program. */
  startBehind(behind: readonly string[], ...words: string[]): Promise<DaemonProcess> {
    const env = { ...this.shop.env, ...this.place, LANG: "el_GR.UTF-8" };
    return startDaemon(env, ["--channel-first-ms", "200", ...words], { behind });
  }

  /** Kills the program at the end of a test, and its channel ends with it. */
  ends(daemon: DaemonProcess): Promise<void> {
    return endWithChannels(daemon);
  }

  /** The messages with these words that have come to the phone, in order. */
  came(words: string): string[] {
    return this.channel
      .arrived()
      .map(({ text: said }) => said)
      .filter((said) => said.includes(words));
  }
}
