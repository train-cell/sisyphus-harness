/**
 * The socket of the plugin: a raw message from the library maps to one core shape, and what is forwarded, edited, from a bot or an echo of the
 * plugin is never an answer (plan §13, R17, R19, R56). The library is not installed here: the raw messages below are plain data, written from
 * the fields the plugin reads, and the socket is a stand-in (stands in: the WhatsApp library, pending-live).
 */
import { SimClock } from "@harness/cron";
import { afterEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { InboundMessage, OutboundMessage } from "../../src/core/types.ts";
import type { OutgoingContent } from "../../src/whatsapp/outgoing.ts";
import { ownIdOf } from "../../src/whatsapp/outgoing.ts";
import {
  mapRaw,
  type RawContent,
  type RawMessage,
  type Refusal,
  SocketTransport,
  type WhatsAppSocket,
} from "../../src/whatsapp/socket.ts";

const ACCOUNT = "15555550100";
const OWNER_JID = "15555550100@s.whatsapp.net";
const OTHER_JID = "15555550101@s.whatsapp.net";
const BOT_JID = "13135550002@bot";
const GROUP_JID = "120363000000000001@g.us";
const AT = 1798200000;
const RECEIVED = new Date(AT * 1000).toISOString();
const TRAITS = { counts: "characters", most: 4000, settle_ms: 60_000 } as const;

/** Stands in for the library: it records what is sent and hands on what is received. */
class FakeSocket implements WhatsAppSocket {
  readonly sent: Array<{ jid: string; content: OutgoingContent; messageId: string }> = [];
  refuseNext = false;
  #handler: ((raw: RawMessage) => void) | null = null;

  onRawMessage(handler: (raw: RawMessage) => void): void {
    this.#handler = handler;
  }

  async connect(): Promise<void> {
    // nothing is opened: the library is not here
  }

  async close(): Promise<void> {
    // nothing is closed: the library is not here
  }

  async sendMessage(
    jid: string,
    content: OutgoingContent,
    options: { readonly messageId: string },
  ): Promise<void> {
    if (this.refuseNext) {
      this.refuseNext = false;
      throw new Error("the library refused the send");
    }
    this.sent.push({ jid, content, messageId: options.messageId });
  }

  receive(raw: RawMessage): void {
    if (this.#handler === null) throw new Error("no handler is set");
    this.#handler(raw);
  }
}

/** A message from the owner's chat with the account, as the library gives it. */
function fromOwner(id: string, message: RawContent, fromMe = false): RawMessage {
  return { key: { remoteJid: OWNER_JID, id, fromMe }, messageTimestamp: AT, message };
}

const OUT: OutboundMessage = {
  channel: "whatsapp",
  chat_id: ACCOUNT,
  parts: ["the answer"],
  idempotency_key: "answer-1",
};

describe("socket", () => {
  it("a raw message maps to one shape: the chat, the sender, the time in UTC and the text", () => {
    const mapped = mapRaw(fromOwner("A1", { conversation: "δες SIS-1" }), ACCOUNT);
    expect(mapped).toEqual({
      kind: "message",
      mentioned: false,
      message: {
        channel: "whatsapp",
        account: ACCOUNT,
        message_id: "A1",
        sender_id: ACCOUNT,
        chat_id: ACCOUNT,
        chat_kind: "private",
        kind: "text",
        text: "δες SIS-1",
        received_at: RECEIVED,
      } satisfies InboundMessage,
    });
  });

  it("a message this account sends from its own phone is the owner's message, not an echo", () => {
    const mapped = mapRaw(fromOwner("3EB0PHONE", { conversation: "hello" }, true), ACCOUNT);
    expect(mapped.kind).toBe("message");
    if (mapped.kind === "message") expect(mapped.message.sender_id).toBe(ACCOUNT);
  });

  it("a message with our id or with the answer's prefix is an echo of the plugin: known, and not answered", () => {
    expect(mapRaw(fromOwner(ownIdOf("answer-1/0"), { conversation: "x" }, true), ACCOUNT)).toEqual({
      kind: "own",
      id: ownIdOf("answer-1/0"),
    });
    expect(
      mapRaw(fromOwner("3EB0OTHER", { conversation: `${REPLY_PREFIX}ok` }, true), ACCOUNT).kind,
    ).toBe("own");
  });

  it("a forwarded message is refused as an answer: the core never sees it, and the refusal names the chat", async () => {
    const raw = fromOwner("F1", {
      extendedTextMessage: { text: "approve SIS-1 ABCD-EFGH", contextInfo: { isForwarded: true } },
    });
    expect(mapRaw(raw, ACCOUNT)).toEqual({
      kind: "refused",
      reason: "forwarded",
      chat_id: ACCOUNT,
      sender_id: ACCOUNT,
    });
    const socket = new FakeSocket();
    const transport = new SocketTransport({
      socket,
      account: ACCOUNT,
      clock: new SimClock("2026-12-25T07:00:00Z"),
      traits: TRAITS,
    });
    const handed: InboundMessage[] = [];
    const refused: Refusal[] = [];
    transport.onMessage((message) => {
      handed.push(message);
    });
    transport.onRefused((refusal) => refused.push(refusal));
    await transport.connect();
    socket.receive(raw);
    await expect.poll(() => refused.length).toBe(1);
    expect(refused[0]).toEqual({ reason: "forwarded", chat_id: ACCOUNT, sender_id: ACCOUNT });
    expect(handed).toEqual([]);
    await transport.close();
  });

  it("an edited message is refused as an answer: the edit is not read as a new message", async () => {
    const raw = fromOwner("E1", {
      protocolMessage: {
        type: "MESSAGE_EDIT",
        key: { id: "E0" },
        editedMessage: { conversation: "approve SIS-1 ABCD-EFGH" },
      },
    });
    expect(mapRaw(raw, ACCOUNT)).toEqual({
      kind: "refused",
      reason: "edited",
      chat_id: ACCOUNT,
      sender_id: ACCOUNT,
    });
    const socket = new FakeSocket();
    const transport = new SocketTransport({
      socket,
      account: ACCOUNT,
      clock: new SimClock("2026-12-25T07:00:00Z"),
      traits: TRAITS,
    });
    const handed: InboundMessage[] = [];
    const refused: Refusal[] = [];
    transport.onMessage((message) => {
      handed.push(message);
    });
    transport.onRefused((refusal) => refused.push(refusal));
    await transport.connect();
    socket.receive(raw);
    await expect.poll(() => refused.length).toBe(1);
    expect(refused[0]?.reason).toBe("edited");
    expect(handed).toEqual([]);
    await transport.close();
  });

  it("a message of a bot is not answered: it is neither passed on nor refused", () => {
    const raw: RawMessage = {
      key: { remoteJid: OWNER_JID, id: "B1", fromMe: false, participant: BOT_JID },
      messageTimestamp: AT,
      message: { conversation: "hi" },
    };
    expect(mapRaw(raw, ACCOUNT)).toEqual({ kind: "ignored", reason: "bot" });
  });

  it("a voice note maps to kind voice, with a reference to it and no text", () => {
    const mapped = mapRaw(fromOwner("V1", { audioMessage: { ptt: true } }), ACCOUNT);
    expect(mapped.kind).toBe("message");
    if (mapped.kind === "message") {
      expect(mapped.message.kind).toBe("voice");
      expect(mapped.message.media_ref).toBe("V1");
      expect(mapped.message.text).toBeUndefined();
    }
  });

  it("a group message that mentions this account says so, and is a group message", () => {
    const raw: RawMessage = {
      key: { remoteJid: GROUP_JID, id: "G1", fromMe: false, participant: OTHER_JID },
      messageTimestamp: AT,
      message: { extendedTextMessage: { text: "hi", contextInfo: { mentionedJid: [OWNER_JID] } } },
    };
    const mapped = mapRaw(raw, ACCOUNT);
    expect(mapped.kind).toBe("message");
    if (mapped.kind === "message") {
      expect(mapped.mentioned).toBe(true);
      expect(mapped.message.chat_kind).toBe("group");
      expect(mapped.message.chat_id).toBe(`group:${GROUP_JID.replace("@g.us", "")}@g.us`);
      expect(mapped.message.sender_id).toBe("15555550101");
    }
  });

  it("a message whose chat cannot be read is ignored, and nothing is passed on", () => {
    const raw: RawMessage = {
      key: { remoteJid: "not-an-id", id: "U1", fromMe: false },
      messageTimestamp: AT,
      message: { conversation: "x" },
    };
    expect(mapRaw(raw, ACCOUNT)).toEqual({ kind: "ignored", reason: "unreadable" });
  });

  describe("the transport", () => {
    let transport: SocketTransport | undefined;
    afterEach(async () => {
      await transport?.close();
      transport = undefined;
    });

    it("a send that the library refuses throws, so the core counts it as uncertain; lookup decides once the echo comes or the settle time is over", async () => {
      const clock = new SimClock("2026-12-25T07:00:00Z");
      const socket = new FakeSocket();
      transport = new SocketTransport({ socket, account: ACCOUNT, clock, traits: TRAITS });
      await transport.connect();

      socket.refuseNext = true;
      await expect(transport.send(OUT, 0)).rejects.toThrow("the library refused the send");
      expect(await transport.lookup("answer-1/0")).toBe("unknown");
      clock.advance(TRAITS.settle_ms);
      expect(await transport.lookup("answer-1/0")).toBe("absent");

      expect(await transport.send(OUT, 0)).toBe("delivered");
      const [part] = socket.sent.slice(-1);
      expect(part?.jid).toBe(OWNER_JID);
      expect(part?.content).toEqual({ text: `${REPLY_PREFIX}the answer` });
      expect(part?.messageId).toBe(ownIdOf("answer-1/0"));
      socket.receive(
        fromOwner(part?.messageId ?? "", { conversation: `${REPLY_PREFIX}the answer` }, true),
      );
      expect(await transport.lookup("answer-1/0")).toBe("present");
    });

    it("a message is handed on once, in order; a handler that fails gets it again, and the failure is told", async () => {
      const socket = new FakeSocket();
      transport = new SocketTransport({
        socket,
        account: ACCOUNT,
        clock: new SimClock("2026-12-25T07:00:00Z"),
        traits: TRAITS,
      });
      const calls: string[] = [];
      const failures: unknown[] = [];
      transport.onMessage((message) => {
        calls.push(message.message_id);
        if (calls.length === 1) throw new Error("the handler failed once");
      });
      transport.onFailure((error) => failures.push(error));
      await transport.connect();

      socket.receive(fromOwner("H1", { conversation: "first" }));
      await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(2);
      expect(calls).toEqual(["H1", "H1"]);
      expect(failures).toHaveLength(1);
      expect(String(failures[0])).toContain("the handler failed once");
    });
  });
});
