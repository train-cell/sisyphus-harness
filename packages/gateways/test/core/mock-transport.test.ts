/** Each scripted fault of the channel, seen through the mock transport over loopback (plan §13). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayError } from "../../src/core/errors.ts";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { replyKey } from "../../src/core/outbox.ts";
import type { InboundMessage } from "../../src/core/types.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { reply, transportTo } from "../support/fixtures.ts";

const KEY = `${replyKey("probe")}/0`;

describe("MockTransport", () => {
  let channel: FakeChannel;
  let transport: MockTransport;
  beforeEach(async () => {
    channel = await startFakeChannel();
    transport = transportTo(channel);
  });
  afterEach(async () => {
    await transport.close();
    await channel.close();
  });

  it("a part that arrives is delivered and then looked up as present, in Greek and in English", async () => {
    const message = reply("probe", "chat-1", ["Καλημέρα", "good morning"]);
    expect(await transport.send(message, 0)).toBe("delivered");
    expect(await transport.lookup(KEY)).toBe("present");
    expect(channel.countOf(KEY)).toBe(1);
  });

  it("a part that is lost on the way is uncertain and looks absent", async () => {
    channel.script(["lost"]);
    expect(await transport.send(reply("probe", "chat-1", ["x"]), 0)).toBe("uncertain");
    expect(await transport.lookup(KEY)).toBe("absent");
  });

  it("an answer lost after sending is uncertain, and the part looks present", async () => {
    channel.script(["answer-lost"]);
    expect(await transport.send(reply("probe", "chat-1", ["x"]), 0)).toBe("uncertain");
    expect(await transport.lookup(KEY)).toBe("present");
  });

  it("a refusal is a refusal, and the part does not arrive", async () => {
    channel.script(["refused"]);
    expect(await transport.send(reply("probe", "chat-1", ["x"]), 0)).toBe("refused");
    expect(await transport.lookup(KEY)).toBe("absent");
  });

  it("a channel that answers 503 is uncertain, and keeps answering lookups", async () => {
    channel.script(["down"]);
    expect(await transport.send(reply("probe", "chat-1", ["x"]), 0)).toBe("uncertain");
    expect(await transport.lookup(KEY)).toBe("absent");
  });

  it("a slow answer after a timeout is uncertain, and the part that arrived is found", async () => {
    const slow = new MockTransport({ url: channel.url, timeoutMs: 300, pollMs: 20 });
    channel.script(["slow:1500"]);
    expect(await slow.send(reply("probe", "chat-1", ["x"]), 0)).toBe("uncertain");
    expect(await slow.lookup(KEY)).toBe("present");
    await slow.close();
  });

  it("a channel that cannot tell gives unknown, and that is not absent", async () => {
    channel.cannotTell(true);
    expect(await transport.lookup(KEY)).toBe("unknown");
  });

  it("a lookup with no answer is an error that says the channel is down, and never a guess", async () => {
    await channel.close();
    await expect(transport.lookup(KEY)).rejects.toMatchObject({ code: "ERR_CHANNEL_DOWN" });
    channel = await startFakeChannel();
    transport = transportTo(channel);
  });

  it("reconnects after the channel has been down, and gets the messages that come later", async () => {
    const received: InboundMessage[] = [];
    transport.onMessage((message) => received.push(message));
    channel.failNextPolls(3);
    await transport.connect();
    channel.push(inbound("in-1"));
    await expect.poll(() => received.map((item) => item.message_id)).toEqual(["in-1"]);
  });

  it("a message that the channel delivers twice reaches the handler twice, as the channel did it", async () => {
    const received: string[] = [];
    transport.onMessage((message) => received.push(message.message_id));
    await transport.connect();
    channel.push(inbound("dup-1"));
    channel.push(inbound("dup-1"));
    await expect.poll(() => received).toEqual(["dup-1", "dup-1"]);
  });

  it("a message that could not be kept comes again, and the one behind it waits for its turn", async () => {
    const received: string[] = [];
    let failures = 2;
    transport.onMessage(async (message) => {
      received.push(message.message_id);
      if (message.message_id === "πρώτο" && failures-- > 0) throw new Error("the kernel is away");
    });
    channel.push(inbound("πρώτο"));
    channel.push(inbound("second"));
    await transport.connect();
    await expect.poll(() => received).toEqual(["πρώτο", "πρώτο", "πρώτο", "second"]);
  });

  it("messages that come in reverse order are handed over in the order of the channel, each one once", async () => {
    const received: string[] = [];
    transport.onMessage((message) => received.push(message.message_id));
    channel.push(inbound("ο-πρώτος"));
    channel.push(inbound("second"));
    channel.reverseNextPoll();
    await transport.connect();
    await expect.poll(() => received).toEqual(["ο-πρώτος", "second"]);
  });

  it("refuses a channel address that is not on this machine, and a name that a resolver could move", () => {
    expect(
      () => new MockTransport({ url: "http://192.0.2.10:9", timeoutMs: 100, pollMs: 10 }),
    ).toThrow(/ERR_MOCK_EXTERNAL/);
    expect(
      () => new MockTransport({ url: "http://localhost:9", timeoutMs: 100, pollMs: 10 }),
    ).toThrow(GatewayError);
    expect(
      () => new MockTransport({ url: "https://127.0.0.1:9", timeoutMs: 100, pollMs: 10 }),
    ).toThrow(/ERR_MOCK_EXTERNAL/);
  });
});

function inbound(id: string): Record<string, unknown> {
  return {
    channel: "mock",
    account: "assistant-1",
    message_id: id,
    sender_id: "owner-1",
    chat_id: "chat-1",
    chat_kind: "private",
    kind: "text",
    text: "γεια",
    received_at: "2026-12-24T07:00:00Z",
  };
}
