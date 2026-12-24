/** The outbox worker in one process, against the real kernel and the channel on loopback (plan Appendix A, §13). */
import { SimClock, SystemClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askOwner, QUESTIONS, replyKey } from "../../src/core/outbox.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, reply, transportTo } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

describe("OutboxWorker", () => {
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

  const worker = (clock = new SystemClock()) => {
    const transport = transportTo(channel);
    return new OutboxWorker({
      kernel: home.system,
      transport,
      channel: "mock",
      owner: "test-worker",
      clock,
    });
  };

  it("a reply goes through the kernel outbox once and is acknowledged", async () => {
    await enqueue(home.system, reply("reply-1", "chat-1", ["Γεια σου", "hello"]));
    await worker().takeLease();
    const report = await worker().drain();
    expect(report.sent).toBe(2);
    expect(channel.countOf(`${replyKey("reply-1")}/0`)).toBe(1);
    expect(channel.countOf(`${replyKey("reply-1")}/1`)).toBe(1);
    const { created, outbox } = await home.system.call("ledger.outbox_enqueue", {
      target: "gateway/mock",
      key: replyKey("reply-1"),
      payload: {
        channel: "mock",
        chat_id: "chat-1",
        parts: ["Γεια σου", "hello"],
        idempotency_key: replyKey("reply-1"),
      },
      next_retry_utc: new Date().toISOString(),
    });
    expect(created).toBe(false);
    expect(outbox.state).toBe("acked");
  });

  it("an answer lost after sending is looked up and not sent again", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("reply-2", "chat-1", ["Έτοιμο"]));
    await worker().takeLease();
    const first = await worker().drain();
    expect(first.acked).toBe(0);
    expect(channel.countOf(`${replyKey("reply-2")}/0`)).toBe(1);
    const second = await worker().drain();
    expect(second.acked).toBe(1);
    expect(second.sent).toBe(0);
    expect(channel.countOf(`${replyKey("reply-2")}/0`)).toBe(1);
  });

  it("a send that never arrived is sent by the next run, once", async () => {
    channel.script(["lost"]);
    await enqueue(home.system, reply("reply-3", "chat-1", ["Ξανά"]));
    await worker().takeLease();
    expect((await worker().drain()).acked).toBe(0);
    expect(channel.countOf(`${replyKey("reply-3")}/0`)).toBe(0);
    expect((await worker().drain()).acked).toBe(1);
    expect(channel.countOf(`${replyKey("reply-3")}/0`)).toBe(1);
  });

  it("when the channel cannot tell, the owner is asked and nothing is sent twice", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("reply-4", "chat-1", ["Ερώτηση"]));
    await worker().takeLease();
    await worker().drain();
    expect(channel.countOf(`${replyKey("reply-4")}/0`)).toBe(1);
    channel.cannotTell(true);
    const asked = await worker().drain();
    expect(asked.asked).toBe(1);
    expect((await worker().drain()).asked).toBe(0);
    expect(channel.countOf(`${replyKey("reply-4")}/0`)).toBe(1);
    const question = await home.system.call("ledger.outbox_enqueue", {
      target: QUESTIONS,
      key: `ask:${replyKey("reply-4")}`,
      payload: {
        reason: "unsure_delivery",
        channel: "mock",
        chat_id: "chat-1",
        reply_key: replyKey("reply-4"),
      },
      next_retry_utc: new Date().toISOString(),
    });
    expect(question.created).toBe(false);
  });

  it("the order inside one chat is kept while another chat is unsure", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("a1", "chat-A", ["πρώτο A"]));
    await enqueue(home.system, reply("a2", "chat-A", ["δεύτερο A"]));
    await enqueue(home.system, reply("b1", "chat-B", ["πρώτο B"]));
    await worker().takeLease();
    const w = worker();
    await w.pass();
    const sentSoFar = channel.arrived().map((item) => item.key);
    expect(sentSoFar).toEqual([`${replyKey("a1")}/0`, `${replyKey("b1")}/0`]);
    await w.drain();
    const order = channel
      .arrived()
      .filter((item) => item.chat_id === "chat-A")
      .map((item) => item.key);
    expect(order).toEqual([`${replyKey("a1")}/0`, `${replyKey("a2")}/0`]);
  });

  it("a clock that jumps back, or sleeps, sends nothing twice", async () => {
    const clock = new SimClock("2026-10-25T02:30:00Z");
    await enqueue(home.system, reply("reply-5", "chat-1", ["Ώρα"]));
    await worker(clock).takeLease();
    await worker(clock).drain();
    clock.set("2026-10-25T01:30:00Z");
    clock.sleep(6 * 3_600_000);
    await worker(clock).drain();
    expect(channel.countOf(`${replyKey("reply-5")}/0`)).toBe(1);
  });

  it("the question to the owner is written once", async () => {
    const clock = new SystemClock();
    const first = await askOwner(
      home.system,
      { channel: "mock", chat_id: "c", key: replyKey("q") },
      "refused",
      clock,
    );
    const second = await askOwner(
      home.system,
      { channel: "mock", chat_id: "c", key: replyKey("q") },
      "refused",
      clock,
    );
    expect([first, second]).toEqual([true, false]);
  });
});
