/**
 * The recovery after a sleep inside a channel that works (plan §13, R9 and R10): its loop does it in place of a pass, so nothing is sent twice, and
 * whoever has asked hears when it is done. The kernel, the outbox and the loop are the real ones; the network is a stand-in (`networkTo`).
 */

import { SystemClock } from "@harness/cron";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type RunningChannel, startChannel } from "../../src/core/channel.ts";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { replyKey, waitingRows } from "../../src/core/outbox.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, gatewayOn, leaseOf, reply, TRAITS } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { type Network, networkTo } from "../support/network.ts";

let home: TestHome;
let channel: FakeChannel;
let network: Network;
let running: RunningChannel | undefined;
/** Longer than the test: only what asks the loop begins a new round. */
const PAUSE_MS = 10 * 60_000;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  network = await networkTo(channel.url);
  const transport = new MockTransport({
    url: network.url,
    timeoutMs: 2_000,
    pollMs: 60_000,
    traits: TRAITS,
  });
  const lease = leaseOf(home.system);
  const clock = new SystemClock();
  channel.script(["answer-lost"]);
  await enqueue(home.system, reply("r-1", "chat-1", ["Έτοιμο"]));
  running = await startChannel({
    transport,
    gateway: gatewayOn(home.system, { answer: async ({ text }) => text }),
    worker: new OutboxWorker({ kernel: home.system, transport, channel: "mock", lease, clock }),
    note: () => undefined,
    pauseMs: PAUSE_MS,
  });
  // It has arrived, and the channel never said so.
  await expect.poll(() => channel.arrived().length, { timeout: 20_000 }).toBe(1);
});
afterEach(async () => {
  await running?.close();
  await network.close();
  await channel.close();
  await home.close();
});

it("reaches the channel again, looks up what was uncertain, and sends nothing twice", async () => {
  expect(await waitingRows(home.system, "gateway/mock")).toHaveLength(1);
  network.down(2);
  const report = await running?.wake(3 * 3_600_000);
  expect(report).toMatchObject({
    slept_ms: 3 * 3_600_000,
    reconnected: { connected: true, tries: 3 },
    pass: { acked: 1, sent: 0 },
  });
  expect(await waitingRows(home.system, "gateway/mock")).toEqual([]);
  expect(channel.countOf(`${replyKey("r-1")}/0`)).toBe(1);
}, 60_000);

it("a close ends the pauses between the tries at once, and whoever has asked hears it", async () => {
  network.down(1_000);
  const asked = running?.wake(1_000);
  const heard = expect(asked).rejects.toMatchObject({ code: "ERR_CHANNEL_CLOSED" });
  // The third try comes after three seconds, so by then the loop is in the pauses.
  await expect.poll(() => network.refused(), { timeout: 20_000 }).toBeGreaterThan(1);
  await running?.close();
  await heard;
  await expect(running?.wake(1)).rejects.toMatchObject({ code: "ERR_CHANNEL_CLOSED" });
}, 60_000);
