/** One shape for each message, checked strictly. The shapes are the ones the whole of M6 uses (plan §13). */
import { describe, expect, it } from "vitest";
import { type InboundMessage, parseInbound, parseOutbound, partKey } from "../../src/core/types.ts";

const good = (): Record<string, unknown> => ({
  channel: "mock",
  account: "assistant-1",
  message_id: "m-0001",
  sender_id: "owner-1",
  chat_id: "chat-1",
  chat_kind: "private",
  kind: "text",
  text: "Καλημέρα",
  received_at: "2026-12-24T07:00:00Z",
});

describe("parseInbound", () => {
  it("accepts a text message in Greek and in English", () => {
    const greek: InboundMessage = parseInbound(good());
    expect(greek.text).toBe("Καλημέρα");
    const english = parseInbound({ ...good(), text: "Run the tests" });
    expect(english.kind).toBe("text");
  });

  it("refuses a message with an unknown field, a missing field or a wrong type", () => {
    expect(() => parseInbound({ ...good(), admin: true })).toThrow(/ERR_INBOUND_SHAPE/);
    const { chat_id: _chat, ...missing } = good();
    expect(() => parseInbound(missing)).toThrow(/ERR_INBOUND_SHAPE/);
    expect(() => parseInbound({ ...good(), chat_kind: "channel" })).toThrow(/ERR_INBOUND_SHAPE/);
    expect(() => parseInbound({ ...good(), received_at: "yesterday" })).toThrow(
      /ERR_INBOUND_SHAPE/,
    );
    expect(() => parseInbound("not an object")).toThrow(/ERR_INBOUND_SHAPE/);
    expect(() => parseInbound(null)).toThrow(/ERR_INBOUND_SHAPE/);
  });

  it("refuses a message whose text is longer than the limit", () => {
    expect(() => parseInbound({ ...good(), text: "α".repeat(20_001) })).toThrow(
      /ERR_INBOUND_SHAPE/,
    );
  });
});

describe("the IDs of a message", () => {
  it("are one word each, without signs that nobody sees, and a field without a value is no field", () => {
    for (const field of ["message_id", "sender_id", "chat_id", "reply_to", "media_ref"])
      for (const wrong of ["", "a b", "a\u0000b", "a\u200bb", "\ud800", 7, null, {}])
        expect(() => parseInbound({ ...good(), [field]: wrong })).toThrow(/ERR_INBOUND_SHAPE/);
    const parsed = parseInbound({ ...good(), reply_to: undefined, media_ref: "φωνή-1" });
    expect(Object.keys(parsed)).not.toContain("reply_to");
    expect(parsed.media_ref).toBe("φωνή-1");
  });
});

describe("parseOutbound and partKey", () => {
  const outbound = {
    channel: "mock",
    chat_id: "chat-1",
    parts: ["Γεια", "Hello"],
    idempotency_key: "reply-7",
  };

  it("accepts an outbound message and names each part by its key", () => {
    expect(parseOutbound(outbound).parts).toHaveLength(2);
    expect(partKey(parseOutbound(outbound), 1)).toBe("reply-7/1");
  });

  it("refuses an outbound message without parts or with an empty part", () => {
    expect(() => parseOutbound({ ...outbound, parts: [] })).toThrow(/ERR_OUTBOUND_SHAPE/);
    expect(() => parseOutbound({ ...outbound, parts: [""] })).toThrow(/ERR_OUTBOUND_SHAPE/);
    expect(() => parseOutbound({ ...outbound, idempotency_key: "" })).toThrow(/ERR_OUTBOUND_SHAPE/);
  });
});
