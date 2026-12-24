/**
 * A real SIGKILL at each point of a send, in a real worker process (plan Appendix A, build gate M6: no duplicate after a crash).
 * The worker is killed at the point, then started again and must finish with exactly one copy of every part.
 */
import { runProgram, runUntilFault } from "@harness/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replyKey } from "../../src/core/outbox.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, reply, WORKER, workerEnv } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const env = (home: TestHome, channel: FakeChannel) => ({
  command: process.execPath,
  args: [WORKER],
  env: workerEnv(home.home, channel, "worker-under-test"),
});

describe("a kill at each point of a send", () => {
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

  const points = [
    "gateway.send.before-lookup",
    "gateway.send.before-send",
    "gateway.send.after-send",
    "gateway.send.before-ack",
  ];

  for (const point of points) {
    it(`a kill at ${point} loses nothing and doubles nothing`, async () => {
      await enqueue(home.system, reply("k1", "chat-1", ["Πρώτο"]));
      await enqueue(home.system, reply("k2", "chat-1", ["Second"]));
      const killed = await runUntilFault({ ...env(home, channel), fault: point });
      expect(killed).toMatchObject({ signal: "SIGKILL" });
      const again = await runProgram(env(home, channel));
      expect(again.exitCode).toBe(0);
      expect(channel.countOf(`${replyKey("k1")}/0`)).toBe(1);
      expect(channel.countOf(`${replyKey("k2")}/0`)).toBe(1);
      expect(channel.arrived().map((item) => item.key)).toEqual([
        `${replyKey("k1")}/0`,
        `${replyKey("k2")}/0`,
      ]);
      expect(
        await home.system.call("ledger.outbox_pending", { target: "gateway/mock", limit: 10 }),
      ).toEqual([]);
    });
  }

  it("a kill before the second send of a chat keeps the first reply and sends the second once", async () => {
    await enqueue(home.system, reply("m1", "chat-1", ["ένα"]));
    await enqueue(home.system, reply("m2", "chat-1", ["two"]));
    await runUntilFault({ ...env(home, channel), fault: "gateway.send.before-send:2" });
    expect(channel.countOf(`${replyKey("m1")}/0`)).toBe(1);
    expect(channel.countOf(`${replyKey("m2")}/0`)).toBe(0);
    expect((await runProgram(env(home, channel))).exitCode).toBe(0);
    expect(channel.countOf(`${replyKey("m2")}/0`)).toBe(1);
  });

  it("a kill between two parts of one reply sends the part that is missing and no other", async () => {
    await enqueue(home.system, reply("parts", "chat-1", ["one", "two", "three"]));
    await runUntilFault({ ...env(home, channel), fault: "gateway.send.after-send:2" });
    expect((await runProgram(env(home, channel))).exitCode).toBe(0);
    for (const index of [0, 1, 2]) expect(channel.countOf(`${replyKey("parts")}/${index}`)).toBe(1);
  });

  it("a kill after the channel has the part, but before the answer is written, sends nothing again", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("lost-answer", "chat-1", ["ok"]));
    // The first run sends, and the answer is lost: the reply stays waiting.
    expect((await runProgram(env(home, channel))).exitCode).toBe(0);
    expect(channel.countOf(`${replyKey("lost-answer")}/0`)).toBe(1);
    // The second run finds the part at the channel and is killed before it writes the acknowledgement.
    await runUntilFault({ ...env(home, channel), fault: "gateway.send.before-ack" });
    expect((await runProgram(env(home, channel))).exitCode).toBe(0);
    expect(channel.countOf(`${replyKey("lost-answer")}/0`)).toBe(1);
    expect(
      await home.system.call("ledger.outbox_pending", { target: "gateway/mock", limit: 10 }),
    ).toEqual([]);
  });
});
