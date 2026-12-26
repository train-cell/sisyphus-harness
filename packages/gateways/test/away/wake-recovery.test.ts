/**
 * After waking up (plan §13): the channel is reached again with growing pauses, an answer lost before the sleep is looked up and not sent
 * again, a channel that stays down gives up after its tries, and two wakes in a row share one recovery. The outbox, the kernel and the
 * channel are the real ones; the network between them is a stand-in of this test (see `networkTo`).
 */
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SleepWatch } from "../../src/away/sleep.ts";
import { WakeRecovery } from "../../src/away/wake.ts";
import { replyKey, targetOf, waitingRows } from "../../src/core/outbox.ts";
import { MockTransport } from "../../src/core/types.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, leaseOf, reply, TRAITS } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** stands in: the network between this computer and a channel, which a test may not reach. Its next requests answer 503 on purpose. */
interface Network {
  readonly url: string;
  down(count: number): void;
  accepted(): number;
  close(): Promise<void>;
}

async function networkTo(target: string): Promise<Network> {
  const port = Number(new URL(target).port);
  let refusing = 0;
  let accepted = 0;
  const open = new Set<Socket>();
  const server: Server = createServer((client) => {
    client.on("error", () => undefined);
    open.add(client);
    client.on("close", () => open.delete(client));
    if (refusing > 0) {
      refusing -= 1;
      client.end(
        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
      );
      return;
    }
    accepted += 1;
    const upstream = connect(port, "127.0.0.1");
    open.add(upstream);
    client.pipe(upstream).on("error", () => undefined);
    upstream.pipe(client).on("error", () => undefined);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => open.delete(upstream));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port: own } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${own}`,
    down: (count) => {
      refusing = count;
    },
    accepted: () => accepted,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("after waking up", () => {
  let home: TestHome;
  let channel: FakeChannel;
  let clock: SimClock;
  let network: Network | undefined;
  let waits: number[];
  const transports: MockTransport[] = [];

  beforeEach(async () => {
    home = await openHome();
    channel = await startFakeChannel();
    clock = new SimClock("2026-12-26T08:00:00Z");
    network = undefined;
    waits = [];
  });
  afterEach(async () => {
    for (const reached of transports.splice(0)) await reached.close();
    await network?.close();
    await channel.close();
    await home.close();
  });

  const part = (name: string, index = 0): string => `${replyKey(name)}/${index}`;
  const keys = (): string[] => channel.arrived().map((item) => item.key);
  /** Waits are simulated: a pause moves the clock, and nothing sleeps for real. */
  const wait = (ms: number): Promise<void> => {
    waits.push(ms);
    clock.advance(ms);
    return Promise.resolve();
  };
  const transportTo = (url: string): MockTransport => {
    const reached = new MockTransport({ url, timeoutMs: 2_000, pollMs: 60_000, traits: TRAITS });
    transports.push(reached);
    return reached;
  };
  const workerOn = (reached: MockTransport): OutboxWorker =>
    new OutboxWorker({
      kernel: home.system,
      transport: reached,
      channel: "mock",
      lease: leaseOf(home.system, "wake-test"),
      clock,
    });

  it("a wake in the middle of a delivery: an answer lost before the sleep is looked up, and the reply is not sent again", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("reply-1", "chat-1", ["Έτοιμο"]));
    const reached = transportTo(channel.url);
    const worker = workerOn(reached);
    const watch = new SleepWatch(clock);
    expect((await worker.pass()).waiting).toBe(1);
    clock.sleep(10 * MINUTE);
    const slept = watch.look();
    const recovery = new WakeRecovery({
      transport: reached,
      worker,
      clock,
      wait,
      random: () => 0.5,
    });

    const report = await recovery.wake(slept);

    expect(report).toMatchObject({
      slept_ms: 10 * MINUTE,
      reconnected: { connected: true, tries: 1, waited_ms: 0 },
      pass: { acked: 1, sent: 0, stopped: null },
    });
    expect(keys()).toEqual([part("reply-1")]);
    expect(channel.countOf(part("reply-1"))).toBe(1);
    expect(await waitingRows(home.system, targetOf("mock"))).toEqual([]);
  });

  it("a channel that comes back late is reached with growing pauses, and what waited is sent", async () => {
    network = await networkTo(channel.url);
    network.down(3);
    await enqueue(home.system, reply("reply-2", "chat-1", ["Ξανά"]));
    const reached = transportTo(network.url);
    const worker = workerOn(reached);
    const watch = new SleepWatch(clock);
    clock.sleep(8 * HOUR);
    const slept = watch.look();
    const recovery = new WakeRecovery({
      transport: reached,
      worker,
      clock,
      wait,
      random: () => 0.5,
    });

    const report = await recovery.wake(slept);

    // The pauses double. The random part is 20 % in each direction, and this test takes its middle, so that the pauses are exact.
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(report).toMatchObject({
      slept_ms: 8 * HOUR,
      reconnected: { connected: true, tries: 4, waited_ms: 7_000 },
      pass: { acked: 1, sent: 1, stopped: null },
    });
    expect(keys()).toEqual([part("reply-2")]);
  });

  it("a channel that stays down gives up after its tries, and nothing is sent", async () => {
    network = await networkTo(channel.url);
    network.down(1_000);
    await enqueue(home.system, reply("reply-3", "chat-1", ["Μένει"]));
    const reached = transportTo(network.url);
    const recovery = new WakeRecovery({
      transport: reached,
      worker: workerOn(reached),
      clock,
      wait,
      random: () => 0.5,
      tries: 3,
    });

    const report = await recovery.wake(HOUR);

    expect(report).toMatchObject({
      reconnected: { connected: false, tries: 3, waited_ms: 3_000 },
      pass: null,
    });
    expect(keys()).toEqual([]);
    expect(await waitingRows(home.system, targetOf("mock"))).toHaveLength(1);
  });

  it("two wakes in a row share one recovery: the second asks for the first, and the reply goes out once", async () => {
    await enqueue(home.system, reply("reply-4", "chat-1", ["Ένα"]));
    const reached = transportTo(channel.url);
    const recovery = new WakeRecovery({
      transport: reached,
      worker: workerOn(reached),
      clock,
      wait,
      random: () => 0.5,
    });

    const first = recovery.wake(10 * MINUTE);
    const second = recovery.wake(10 * MINUTE);

    expect(second).toBe(first);
    expect(await first).toMatchObject({ pass: { acked: 1, sent: 1 } });
    expect(keys()).toEqual([part("reply-4")]);
  });
});
