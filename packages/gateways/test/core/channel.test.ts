/** The loop of one channel, with the real kernel, gateway, worker and transport (plan §13). Only the servers of the channel are played. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { startChannel } from "../../src/core/channel.ts";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, gatewayOn, inbound, reply, transportTo, workerOn } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

let home: TestHome;
let channel: FakeChannel;
beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
});
afterEach(async () => {
  await channel.close();
  await home.close();
});

/** A pause that is much longer than anything between two looks here. */
const PAUSE_MS = 6_000;

it("a message that comes while the loop is looking is looked at at once, whatever has begun that look", async () => {
  const gateway = gatewayOn(home.system, { answer: async ({ text }) => text });
  const parts = { gateway, worker: workerOn(home.system, channel), note: () => undefined };
  const running = await startChannel({
    ...{ transport: transportTo(channel), ...parts, pauseMs: PAUSE_MS },
  });
  const texts = (): string[] => channel.arrived().map(({ text }) => text);
  try {
    // First a look that a message has begun, and then one that comes because the pause was over.
    for (const round of ["α", "b"]) {
      if (round === "α") channel.push(inbound({ message_id: "wakes", text: "#harness wakes" }));
      else {
        await expect.poll(() => waitingRows(home.system, "gateway/mock")).toEqual([]);
        await enqueue(home.system, reply("r-b", "chat-9", ["περιμένει"]));
      }
      let cameIn = 0;
      channel.holdNextLookup(async () => {
        channel.push(
          inbound({ message_id: round, chat_id: `chat-${round}`, text: `#site ${round}` }),
        );
        await expect
          .poll(async () => (await waitingRows(home.system, "inbound/mock")).length)
          .toBeGreaterThan(0);
        cameIn = performance.now();
      });
      await expect
        .poll(texts, { timeout: 4 * PAUSE_MS })
        .toContain(`${REPLY_PREFIX}#site ${round}`);
      expect(cameIn).toBeGreaterThan(0);
      expect(performance.now() - cameIn).toBeLessThan(PAUSE_MS);
    }
  } finally {
    await running.close();
  }
}, 60_000);
