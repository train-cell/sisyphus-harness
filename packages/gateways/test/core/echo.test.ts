/** Echoes of our own answers are not answered again (plan H15). */
import { describe, expect, it } from "vitest";
import { isOwnEcho, OWN_ID_PREFIX, REPLY_PREFIX } from "../../src/core/echo.ts";
import type { InboundMessage } from "../../src/core/types.ts";

const base: InboundMessage = {
  channel: "mock",
  account: "assistant-1",
  message_id: "in-1",
  sender_id: "owner-1",
  chat_id: "chat-1",
  chat_kind: "private",
  kind: "text",
  text: "Γεια",
  received_at: "2026-12-24T07:00:00Z",
};

describe("isOwnEcho", () => {
  it("does not take a message of the owner for an echo", () => {
    expect(isOwnEcho(base, "assistant-1")).toBe(false);
  });

  it("recognizes our own account as the sender", () => {
    expect(isOwnEcho({ ...base, sender_id: "assistant-1" }, "assistant-1")).toBe(true);
  });

  it("recognizes a message ID that carries our marker, in English and in mixed text", () => {
    expect(isOwnEcho({ ...base, message_id: `${OWN_ID_PREFIX}reply-7/0` }, "assistant-1")).toBe(
      true,
    );
    expect(isOwnEcho({ ...base, message_id: "hx-μήνυμα-2" }, "assistant-1")).toBe(true);
  });

  it("recognizes the reply marker in the text, and only at its start", () => {
    expect(isOwnEcho({ ...base, text: `${REPLY_PREFIX}Τα tests πέρασαν` }, "assistant-1")).toBe(
      true,
    );
    expect(isOwnEcho({ ...base, text: `Είπα: ${REPLY_PREFIX}όχι` }, "assistant-1")).toBe(false);
  });
});
