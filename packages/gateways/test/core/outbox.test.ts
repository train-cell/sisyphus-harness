/** The outbox worker in one process, against the real kernel and the channel on loopback (plan Appendix A, §13). */
import { SimClock, SystemClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Attempts } from "../../src/core/attempts.ts";
import { dueRows, replyKey, targetOf, waitingRows } from "../../src/core/outbox.ts";
import { answerQuestion, type OwnerAnswer, openQuestions } from "../../src/core/questions.ts";
import { type DeliveryResult, MockTransport, type OutboundMessage } from "../../src/core/types.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { enqueue, leaseOf, reply, TRAITS, workerOn } from "../support/fixtures.ts";
import { contentFiles, openHome, type TestHome } from "../support/kernel.ts";

const NOTHING = { acked: 0, dropped: 0, sent: 0, asked: 0, waiting: 0, stopped: null };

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
  const keys = (): string[] => channel.arrived().map((item) => item.key);
  const part = (name: string, index = 0): string => `${replyKey(name)}/${index}`;
  /** What the gateway has left behind in the outbox, whatever it is. */
  const leftovers = async (): Promise<string[]> => {
    const targets = ["gateway/mock", "gateway-try/mock", "gateway-answer/mock", "owner/question"];
    const rows = await Promise.all(targets.map((target) => waitingRows(home.system, target)));
    return rows.flat().map((row) => row.idempotency_key);
  };
  const answerOnly = async (answer: OwnerAnswer): Promise<void> => {
    const [question, ...more] = await openQuestions(home.system);
    if (question === undefined) throw new Error("no question waits");
    expect(more).toEqual([]);
    await answerQuestion(home.system, question.outbox_id, answer, new SystemClock());
  };

  it("a reply goes through the kernel outbox once, is closed, and leaves nothing behind", async () => {
    await enqueue(home.system, reply("reply-1", "chat-1", ["Γεια σου", "hello"]));
    const worker = workerOn(home.system, channel);
    expect(await worker.drain()).toEqual({ ...NOTHING, acked: 1, sent: 2 });
    expect(await worker.drain()).toEqual(NOTHING);
    expect(keys()).toEqual([part("reply-1"), part("reply-1", 1)]);
    expect(await leftovers()).toEqual([]);
  });

  it("replies that are too large together all arrive in their order, and one that no line can hold is refused before it waits", async () => {
    const large = (letter: string) => letter.repeat(600_000);
    const letters = ["α", "β", "γ", "δ", "ε", "ζ", "η"];
    for (const [at, letter] of letters.entries())
      await enqueue(home.system, reply(`large-${at}`, "chat-1", [large(letter)]));
    // It fits into the line that brings it, and not into the one that would give it back.
    const most = 4 * 1024 * 1024 - 400;
    await expect(
      enqueue(home.system, reply("too-large", "chat-2", ["x".repeat(most)])),
    ).rejects.toMatchObject({ code: "ERR_SCHEMA_LENGTH" });
    await enqueue(home.system, reply("alone", "chat-2", ["y".repeat(most - 10_000)]));
    await enqueue(home.system, reply("behind", "chat-3", ["Γεια"]));
    const read = async () => (await waitingRows(home.system, "gateway/mock")).length;
    expect(await read()).toBe(9);
    const kept = contentFiles(home.home).length;
    // The next looks know what fits. Each answer that is too large would be written into the store once more.
    for (const _ of [1, 2, 3]) expect(await read()).toBe(9);
    expect(contentFiles(home.home)).toHaveLength(kept);
    expect(await workerOn(home.system, channel).drain()).toEqual({ ...NOTHING, acked: 9, sent: 9 });
    const arrived = channel.arrived().map(({ text }) => text.slice(0, 1));
    expect(arrived).toEqual([...letters, "y", "Γ"]);
  });

  it("an answer lost after sending is looked up and not sent again", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("reply-2", "chat-1", ["Έτοιμο"]));
    const worker = workerOn(home.system, channel);
    expect(await worker.pass()).toEqual({ ...NOTHING, waiting: 1 });
    expect(await worker.pass()).toEqual({ ...NOTHING, acked: 1 });
    expect(keys()).toEqual([part("reply-2")]);
  });

  it("a send that never arrived is sent again only when it cannot come any more", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const worker = workerOn(home.system, channel, { clock, traits: { settle_ms: 60_000 } });
    channel.script(["lost"]);
    await enqueue(home.system, reply("reply-3", "chat-1", ["Ξανά"]));
    expect((await worker.pass()).waiting).toBe(1);
    clock.advance(59_000);
    // The clock of the day says that a year has passed. It does not count.
    clock.set("2027-12-24T07:00:00Z");
    expect(await worker.pass()).toEqual({ ...NOTHING, waiting: 1 });
    expect(keys()).toEqual([]);
    clock.advance(1_000);
    expect(await worker.pass()).toEqual({ ...NOTHING, acked: 1, sent: 1 });
    expect(keys()).toEqual([part("reply-3")]);
  });

  it("a send that arrives late, after the worker is gone, is not sent again by the next one", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const traits = { settle_ms: 60_000 };
    channel.script(["late"]);
    await enqueue(home.system, reply("late", "chat-1", ["αργεί"]));
    await workerOn(home.system, channel, { clock, traits }).pass();
    // Another program goes on. The channel says "absent", and that is true at this moment.
    const next = workerOn(home.system, channel, { clock, traits });
    expect(await next.pass()).toEqual({ ...NOTHING, waiting: 1 });
    channel.arriveLate();
    expect(await next.pass()).toEqual({ ...NOTHING, acked: 1 });
    expect(keys()).toEqual([part("late")]);
  });

  it("a channel that never can tell gets each part once, and nobody is asked while nothing goes wrong", async () => {
    channel.cannotTell(true);
    await enqueue(home.system, reply("plain", "chat-1", ["ένα", "two"]));
    expect(await workerOn(home.system, channel).drain()).toEqual({ ...NOTHING, acked: 1, sent: 2 });
    expect(keys()).toEqual([part("plain"), part("plain", 1)]);
  });

  for (const [answer, copies] of [
    ["arrived", 1],
    ["again", 2],
    ["drop", 1],
  ] as const) {
    it(`when the channel cannot tell, the owner is asked once, and "${answer}" lets the chat go on`, async () => {
      channel.cannotTell(true);
      channel.script(["answer-lost"]);
      await enqueue(home.system, reply("unsure", "chat-1", ["Ερώτηση, a question"]));
      await enqueue(home.system, reply("behind", "chat-1", ["πίσω"]));
      const worker = workerOn(home.system, channel);
      expect(await worker.drain()).toEqual({ ...NOTHING, waiting: 2 });
      expect(await worker.drain()).toEqual({ ...NOTHING, asked: 1, waiting: 2 });
      expect(await worker.drain()).toEqual({ ...NOTHING, waiting: 2 });
      expect(await openQuestions(home.system)).toMatchObject([
        {
          reason: "unsure_delivery",
          chat_id: "chat-1",
          reply_key: replyKey("unsure"),
          begins: "Ερώτηση, a question",
          choices: ["arrived", "again", "drop"],
        },
      ]);
      await answerOnly(answer);
      // The kernel dies after the answer was given, and another program goes on.
      await home.crashAndRestart();
      const next = await workerOn(home.system, channel).drain();
      expect([next.waiting, next.asked]).toEqual([0, 0]);
      // A copy sent after `again` goes under an ID of its own, so the copies are counted by their words.
      expect(channel.arrived().filter((item) => item.text === "Ερώτηση, a question")).toHaveLength(
        copies,
      );
      expect(channel.countOf(part("behind"))).toBe(1);
      expect(await leftovers()).toEqual([]);
    });
  }

  it("a second trouble with the same reply is a question of its own", async () => {
    channel.cannotTell(true);
    channel.script(["answer-lost", "refused", "refused"]);
    await enqueue(home.system, reply("twice", "chat-1", ["δύο φορές"]));
    const worker = workerOn(home.system, channel);
    await worker.pass();
    expect((await worker.pass()).asked).toBe(1);
    await answerOnly("again");
    expect((await worker.pass()).asked).toBe(1);
    expect((await openQuestions(home.system)).map((one) => one.reason)).toEqual(["refused"]);
    await answerOnly("again");
    expect((await worker.pass()).asked).toBe(1);
    await answerOnly("again");
    expect(await worker.pass()).toMatchObject({ acked: 1, waiting: 0 });
    expect(await leftovers()).toEqual([]);
  });

  it("a question is answered once, and only with an answer that it has", async () => {
    channel.cannotTell(true);
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("once", "chat-1", ["μία"]));
    const worker = workerOn(home.system, channel);
    await worker.pass();
    await worker.pass();
    const [question] = await openQuestions(home.system);
    const id = question?.outbox_id ?? "";
    const clock = new SystemClock();
    await answerQuestion(home.system, id, "arrived", clock);
    await expect(answerQuestion(home.system, id, "again", clock)).rejects.toThrow(/ERR_QUESTION/);
    await home.system.call("ledger.outbox_enqueue", {
      target: "gateway/mock",
      key: "wh:ci:1",
      payload: { hook: "ci" },
      next_retry_utc: clock.now().toISOString(),
    });
    await worker.pass();
    const [malformed] = await openQuestions(home.system);
    expect(malformed).toMatchObject({ reason: "malformed", choices: ["drop"] });
    const about = malformed?.outbox_id ?? "";
    await expect(answerQuestion(home.system, about, "again", clock)).rejects.toThrow(/drop/);
    await answerQuestion(home.system, about, "drop", clock);
    expect(await worker.drain()).toEqual({ ...NOTHING, dropped: 1 });
    expect(await leftovers()).toEqual([]);
  });

  it("a row that no reply of ours has written is never sent, whoever wrote it", async () => {
    const good = reply("good", "chat-1", ["καλό"]);
    for (const [key, payload] of [
      ["wh:ci:7", { ...good, idempotency_key: "wh:ci:7" }],
      ["hx-other", good],
      ["hx-far", { ...good, channel: "far", idempotency_key: "hx-far" }],
    ] as const)
      await home.system.call("ledger.outbox_enqueue", {
        target: "gateway/mock",
        key,
        payload: { ...payload, parts: [...payload.parts] },
        next_retry_utc: "2026-12-24T07:00:00Z",
      });
    await enqueue(home.system, good);
    const report = await workerOn(home.system, channel).pass();
    expect(report).toMatchObject({ acked: 1, asked: 3 });
    expect(keys()).toEqual([part("good")]);
  });

  it("the order inside one chat is kept while another chat is unsure", async () => {
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("a1", "chat-A", ["πρώτο A"]));
    await enqueue(home.system, reply("a2", "chat-A", ["δεύτερο A"]));
    await enqueue(home.system, reply("b1", "chat-B", ["πρώτο B"]));
    const worker = workerOn(home.system, channel);
    await worker.pass();
    expect(keys()).toEqual([part("a1"), part("b1")]);
    await worker.drain();
    expect(keys()).toEqual([part("a1"), part("b1"), part("a2")]);
  });

  it("more replies than one page that wait for the owner do not hide the one behind them", async () => {
    channel.script(Array.from({ length: 205 }, () => "refused" as const));
    for (let number = 0; number < 205; number += 1)
      await enqueue(home.system, reply(`s${number}`, `chat-${number}`, ["στάση"]));
    await enqueue(home.system, reply("behind", "chat-x", ["πίσω"]));
    const report = await workerOn(home.system, channel).pass();
    expect(report).toEqual({ ...NOTHING, acked: 1, sent: 1, asked: 205, waiting: 205 });
    expect(keys()).toEqual([part("behind")]);
  });

  it("a pass that has lost the lease in a new start of the kernel sends nothing", async () => {
    const own = await KernelClient.connect({ appHome: home.home, as: "system" });
    const first = workerOn(own, channel, { owner: "one" });
    expect((await first.pass()).stopped).toBeNull();
    await home.crashAndRestart();
    const second = workerOn(home.system, channel, { owner: "two" });
    expect((await second.pass()).stopped).toBeNull();
    await enqueue(home.system, reply("x", "chat-1", ["ένα"]));
    expect(await first.drain()).toEqual({ ...NOTHING, stopped: "lease_lost" });
    expect(keys()).toEqual([]);
    expect((await second.drain()).acked).toBe(1);
    own.close();
  });

  it("a kernel that starts again while the channel thinks costs no second copy: the pass ends before its next send", async () => {
    const own = await KernelClient.connect({ appHome: home.home, as: "system" });
    await enqueue(home.system, reply("m1", "chat-1", ["ένα"]));
    await enqueue(home.system, reply("m2", "chat-2", ["two"]));
    // The channel looks, finds nothing, and answers only after another program has sent both.
    channel.holdNextLookup(async () => {
      await home.crashAndRestart();
      const second = workerOn(home.system, channel, { owner: "two" });
      await expect.poll(async () => (await second.drain()).acked).toBe(2);
    });
    const report = await workerOn(own, channel, { owner: "one" }).pass();
    expect(report).toMatchObject({ sent: 0, stopped: "lease_lost" });
    expect(keys()).toEqual([part("m1"), part("m2")]);
    own.close();
  });

  it("a pass whose lease went to another program stops, also when that one has done nothing yet", async () => {
    const own = await KernelClient.connect({ appHome: home.home, as: "system" });
    await enqueue(home.system, reply("m1", "chat-1", ["ένα"]));
    channel.holdNextLookup(async () => {
      await home.crashAndRestart();
      await expect.poll(() => leaseOf(home.system, "two").take()).not.toBeNull();
    });
    const report = await workerOn(own, channel, { owner: "one" }).pass();
    expect(report).toEqual({ ...NOTHING, waiting: 1, stopped: "lease_lost" });
    expect([keys(), await waitingRows(home.system, "gateway-try/mock")]).toEqual([[], []]);
    own.close();
  });

  it("an attempt that somebody else has begun at the same moment is not sent by this one", async () => {
    await enqueue(home.system, reply("m1", "chat-1", ["ένα"]));
    channel.holdNextLookup(async () => {
      const other = new Attempts(home.system, "mock", new SystemClock());
      expect(await other.write(replyKey("m1"), 0, 1, "begun")).toBe(true);
    });
    const report = await workerOn(home.system, channel).pass();
    expect(report).toMatchObject({ sent: 0, waiting: 1 });
    expect(keys()).toEqual([]);
  });

  it("a channel that is down gets nothing, and the replies wait", async () => {
    await enqueue(home.system, reply("down", "chat-1", ["ένα"]));
    const worker = workerOn(home.system, channel);
    await channel.close();
    expect(await worker.drain()).toEqual({ ...NOTHING, waiting: 1, stopped: "channel_down" });
    channel = await startFakeChannel();
    expect((await workerOn(home.system, channel).drain()).acked).toBe(1);
  });

  it("a channel that breaks at one chat holds up no other one, and its error is not hidden", async () => {
    await enqueue(home.system, reply("one", "chat-1", ["πρώτο"]));
    await enqueue(home.system, reply("two", "chat-2", ["second"]));
    // stands in: a plugin of somebody else that has a mistake in it.
    class Broken extends MockTransport {
      override async send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
        if (message.chat_id === "chat-1") throw new TypeError("no such chat");
        return super.send(message, index);
      }
    }
    const transport = new Broken({
      url: channel.url,
      timeoutMs: 2_000,
      pollMs: 20,
      traits: TRAITS,
    });
    const worker = new OutboxWorker({
      ...{ kernel: home.system, transport, channel: "mock" },
      ...{ lease: leaseOf(home.system), clock: new SystemClock() },
    });
    await expect(worker.drain()).rejects.toThrow("no such chat");
    expect(channel.arrived().map(({ chat_id }) => chat_id)).toEqual(["chat-2"]);
    // Nobody knows how far it got, so the channel is asked before the next attempt, as after any lost answer.
    await expect.poll(async () => (await workerOn(home.system, channel).drain()).waiting).toBe(0);
    expect(channel.arrived().map(({ text }) => text)).toEqual(["second", "πρώτο"]);
  });

  it("a clock that jumps back, or sleeps, sends nothing twice", async () => {
    const clock = new SimClock("2026-10-25T02:30:00Z");
    channel.script(["answer-lost"]);
    await enqueue(home.system, reply("reply-5", "chat-1", ["Ώρα"]));
    const worker = workerOn(home.system, channel, { clock, traits: { settle_ms: 60_000 } });
    await worker.pass();
    clock.set("2026-10-25T01:30:00Z");
    clock.sleep(6 * 3_600_000);
    await worker.drain();
    await worker.drain();
    expect(keys()).toEqual([part("reply-5")]);
  });

  it("a clock that is set back after the owner was asked hides neither the question nor the answer", async () => {
    const clock = new SimClock("2026-12-25T10:00:00Z");
    channel.script(["refused"]);
    await enqueue(home.system, reply("reply-back", "chat-1", ["Καλημέρα"]));
    const worker = workerOn(home.system, channel, { clock });
    await worker.pass();
    clock.set("2026-12-25T07:00:00Z");
    const [question] = await openQuestions(home.system);
    expect(question).toMatchObject({ reason: "refused" });
    // The answer is written with the clock before it went back, as by a command that ran just then.
    const before = new SimClock("2026-12-25T10:00:00Z");
    await answerQuestion(home.system, question?.outbox_id ?? "", "drop", before);
    expect(await worker.pass()).toMatchObject({ dropped: 1 });
    expect(await waitingRows(home.system, targetOf("mock"))).toEqual([]);
  });

  it("a row whose time of next attempt has not come waits, and the rows behind it are still read", async () => {
    const sim = new SimClock("2026-12-25T07:00:00Z");
    const target = targetOf("mock");
    const row = (name: string, nextRetry: string) =>
      home.system.call("ledger.outbox_enqueue", {
        target,
        key: replyKey(name),
        payload: { ...reply(name, "chat-1", [name]), parts: [name] },
        next_retry_utc: nextRetry,
      });
    // Thirty-five rows wait until nine o'clock, and the one that is due comes after them: more than a page of rows is ahead of it.
    const later = Array.from({ length: 35 }, (_, at) => `later-${at}`);
    for (const name of later) await row(name, "2026-12-25T09:00:00.000Z");
    await row("due", "2026-12-25T06:00:00.000Z");
    const dueKeys = async (): Promise<string[]> =>
      (await dueRows(home.system, target, sim)).map((one) => one.idempotency_key);
    expect(await dueKeys()).toEqual([replyKey("due")]);
    expect(await waitingRows(home.system, target)).toHaveLength(36);
    // Three hours later the held rows are due, and they come in their order.
    sim.advance(3 * 60 * 60 * 1000);
    expect(await dueKeys()).toEqual([...later.map((name) => replyKey(name)), replyKey("due")]);
  });
});
