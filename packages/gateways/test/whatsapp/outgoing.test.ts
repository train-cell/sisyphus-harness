/** What the plugin sends is marked, so that its echo is known again (plan H15, R35). */
import { describe, expect, it } from "vitest";
import { OWN_ID_PREFIX, REPLY_PREFIX } from "../../src/core/echo.ts";
import { partKey } from "../../src/core/types.ts";
import { markedText, markedVoice, ownIdOf } from "../../src/whatsapp/outgoing.ts";

const OUT = {
  channel: "whatsapp",
  chat_id: "15555550100",
  parts: ["one", "two"],
  idempotency_key: "answer-7",
};

describe("outgoing", () => {
  it("every part carries the own marker, also a voice note", () => {
    const text = markedText(OUT, 1);
    expect(text.content).toEqual({ text: `${REPLY_PREFIX}two` });
    expect(text.messageId.startsWith(OWN_ID_PREFIX)).toBe(true);
    expect(text.messageId).toBe(ownIdOf(partKey(OUT, 1)));

    const voice = markedVoice("answer-7/0", new Uint8Array([1, 2, 3]), "audio/ogg; codecs=opus");
    expect(voice.content).toEqual({
      audio: new Uint8Array([1, 2, 3]),
      ptt: true,
      mimetype: "audio/ogg; codecs=opus",
    });
    expect(voice.messageId.startsWith(OWN_ID_PREFIX)).toBe(true);
    expect(voice.messageId).toBe(ownIdOf("answer-7/0"));
  });

  it("a part that already has the prefix is not given it twice, and the same part always has the same id", () => {
    const ready = { ...OUT, parts: [`${REPLY_PREFIX}ready`] };
    expect(markedText(ready, 0).content).toEqual({ text: `${REPLY_PREFIX}ready` });
    expect(markedText(ready, 0).messageId).toBe(markedText(ready, 0).messageId);
    expect(markedText(OUT, 0).messageId).not.toBe(markedText(OUT, 1).messageId);
  });
});
