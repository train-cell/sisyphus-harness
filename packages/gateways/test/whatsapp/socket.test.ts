/**
 * The socket of the plugin: a raw message from the library maps to one core shape, and what is forwarded, edited, from a bot or an echo of the
 * plugin is never an answer (plan §13, R17, R19, R56). The library is not installed here: the raw messages below are plain data, written from
 * the fields the plugin reads, and the socket is a stand-in (stands in: the WhatsApp library, pending-live).
 */
import { afterEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { InboundMessage, OutboundMessage } from "../../src/core/types.ts";
import { ownIdOf } from "../../src/whatsapp/outgoing.ts";
import {
  mapRaw,
  type RawContent,
  type RawMessage,
  SocketTransport,
} from "../../src/whatsapp/socket.ts";
import { FakeSocket } from "./fake-socket.ts";

const ACCOUNT = "15555550100";
const OWNER_JID = "15555550100@s.whatsapp.net";
const OTHER_JID = "15555550101@s.whatsapp.net";
const BOT_JID = "13135550002@bot";
const GROUP_JID = "120363000000000001@g.us";
const AT = 1798200000;
const RECEIVED = new Date(AT * 1000).toISOString();
const TRAITS = { counts: "characters", most: 4000, settle_ms: 60_000 } as const;

/** A message from the owner's chat with the account, as the library gives it. */
function fromOwner(id: string, message: RawContent, fromMe = false): RawMessage {
  return { key: { remoteJid: OWNER_JID, id, fromMe }, messageTimestamp: AT, message };
}

const long = (letter: string, count: number): RawContent => ({
  conversation: letter.repeat(count),
});

const OUT: OutboundMessage = {
  channel: "whatsapp",
  chat_id: ACCOUNT,
  parts: ["the answer"],
  idempotency_key: "answer-1",
};

describe("socket", () => {
  it("a picture goes to its one chat, with its words and with the id of its own key", async () => {
    const socket = new FakeSocket();
    const transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
    const picture = { bytes: new Uint8Array([1, 2, 3]), mimetype: "image/png" };
    const said = `${REPLY_PREFIX}words`;
    expect(await transport.sendPicture("whatsapp", ACCOUNT, "pic-1", picture, said)).toBe(
      "delivered",
    );
    expect(socket.sent).toEqual([
      {
        jid: OWNER_JID,
        // With a small picture beside it the library makes none, and for that it would write this one into a file.
        content: {
          ...{ image: Buffer.from([1, 2, 3]), caption: said, mimetype: "image/png" },
          jpegThumbnail: "",
        },
        messageId: ownIdOf("pic-1"),
      },
    ]);
  });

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

  it("a forwarded message is free text, marked as forwarded: it is passed on, never refused, and never taken for a command here", async () => {
    const raw = fromOwner("F1", {
      extendedTextMessage: { text: "approve SIS-1 ABCD-EFGH", contextInfo: { isForwarded: true } },
    });
    expect(mapRaw(raw, ACCOUNT)).toEqual({
      kind: "message",
      mentioned: false,
      message: {
        channel: "whatsapp",
        account: ACCOUNT,
        message_id: "F1",
        sender_id: ACCOUNT,
        chat_id: ACCOUNT,
        chat_kind: "private",
        kind: "text",
        text: "approve SIS-1 ABCD-EFGH",
        forwarded: true,
        received_at: RECEIVED,
      } satisfies InboundMessage,
    });
    const socket = new FakeSocket();
    const transport = new SocketTransport({
      socket,
      account: ACCOUNT,
      traits: TRAITS,
    });
    const handed: InboundMessage[] = [];
    transport.onMessage((message) => {
      handed.push(message);
    });
    await transport.connect();
    socket.receive(raw);
    await expect.poll(() => handed.length, { interval: 20, timeout: 30_000 }).toBe(1);
    expect(handed[0]?.forwarded).toBe(true);
    await transport.close();
  });

  it("an edited message is refused as an answer: the edit is not read as a new message", async () => {
    const socket = new FakeSocket();
    const transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
    const handed: InboundMessage[] = [];
    transport.onMessage((message) => {
      handed.push(message);
    });
    await transport.connect();
    socket.receive(fromOwner("E1", { isEdit: true }));
    await expect.poll(() => handed.length, { interval: 20, timeout: 30_000 }).toBe(1);
    // The core gets it without any words, so that the person hears that the edit does not count.
    expect(handed[0]).toMatchObject({ kind: "edited", message_id: "E1", chat_id: ACCOUNT });
    expect(handed[0]).not.toHaveProperty("text");
    await transport.close();
  });

  it("what has no words to read is passed on as unread, and a signal of the phone is not passed on", () => {
    const unread = [{ isOther: true }, { audioMessage: { ptt: false } }, long("x", 20_001)];
    for (const content of unread) {
      const mapped = mapRaw(fromOwner("U1", content), ACCOUNT);
      expect(mapped).toMatchObject({ kind: "message", message: { kind: "unread" } });
      expect(mapped).not.toHaveProperty("message.text");
    }
    expect(mapRaw(fromOwner("U2", long("λ", 20_000)), ACCOUNT)).toMatchObject({
      message: { kind: "text" },
    });
    for (const content of [{}, { isOther: false }, { conversation: " \n" }])
      expect(mapRaw(fromOwner("U3", content), ACCOUNT)).toEqual({
        kind: "ignored",
        reason: "signal",
      });
  });

  it("a message without a usable ID is told and does not reach the library as an error", async () => {
    const socket = new FakeSocket();
    const transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
    const told: unknown[] = [];
    const handed: InboundMessage[] = [];
    transport.onFailure((error) => told.push(error));
    transport.onMessage((message) => {
      handed.push(message);
    });
    await transport.connect();
    socket.receive(fromOwner("two words", { conversation: "hi" }));
    expect(told).toHaveLength(1);
    socket.receive(fromOwner("U4", { conversation: "hi" }));
    await expect.poll(() => handed.length, { interval: 20, timeout: 30_000 }).toBe(1);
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

  it("in a private chat the sender is the chat: a message that names somebody else as its author is nobody's message", () => {
    const inChatOf = (remoteJid: string, participant: string): RawMessage => ({
      key: { remoteJid, id: "P1", fromMe: false, participant },
      messageTimestamp: AT,
      message: { conversation: "approve SIS-1 AB12-CD34" },
    });
    // The words of the owner in the chat of a stranger, and the words of a stranger in the chat of the owner.
    for (const raw of [inChatOf(OTHER_JID, OWNER_JID), inChatOf(OWNER_JID, OTHER_JID)])
      expect(mapRaw(raw, "15555550199")).toEqual({ kind: "ignored", reason: "two_senders" });
    // The same person, named twice and in two spellings, is that person.
    expect(
      mapRaw(inChatOf(OWNER_JID, "15555550100:7@s.whatsapp.net"), "15555550199"),
    ).toMatchObject({ kind: "message", message: { sender_id: ACCOUNT, chat_id: ACCOUNT } });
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

    it("a send that the library refuses throws; the account has no such message, so lookup says absent, and a second send is there", async () => {
      const socket = new FakeSocket();
      transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
      await transport.connect();

      socket.refuseNext = true;
      await expect(transport.send(OUT, 0)).rejects.toThrow("the library refused the send");
      expect(await transport.lookup("answer-1/0")).toBe("absent");

      expect(await transport.send(OUT, 0)).toBe("delivered");
      const [part] = socket.sent.slice(-1);
      expect(part?.jid).toBe(OWNER_JID);
      expect(part?.content).toEqual({ text: `${REPLY_PREFIX}the answer` });
      expect(part?.messageId).toBe(ownIdOf("answer-1/0"));
      expect(await transport.lookup("answer-1/0")).toBe("present");
      socket.receive(
        fromOwner(part?.messageId ?? "", { conversation: `${REPLY_PREFIX}the answer` }, true),
      );
      expect(await transport.lookup("answer-1/0")).toBe("present");
    });

    it("when the account cannot be reached, a send throws and lookup says unknown when the account cannot say: nothing is sent again here", async () => {
      const socket = new FakeSocket();
      transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
      await transport.connect();

      socket.down = true;
      await expect(transport.send(OUT, 0)).rejects.toThrow("the account cannot be reached");
      expect(await transport.lookup("answer-1/0")).toBe("unknown");
      expect(socket.sent).toEqual([]);
    });

    it("a message is handed on once, in order; a handler that fails gets it again, and the failure is told", async () => {
      const socket = new FakeSocket();
      transport = new SocketTransport({
        socket,
        account: ACCOUNT,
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

  it("keeps only the newest echoes: about an older one the account is asked", async () => {
    const socket = new FakeSocket();
    const transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
    await transport.connect();
    const last = 5_000;
    for (let n = 0; n <= last; n += 1)
      socket.receive(fromOwner(ownIdOf(`k-${n}/0`), { conversation: "x" }, true));
    expect(await transport.lookup(`k-${last}/0`)).toBe("present");
    expect(await transport.lookup("k-1/0")).toBe("present");
    expect(socket.looked).toEqual([]);
    await transport.lookup("k-0/0");
    expect(socket.looked).toEqual([ownIdOf("k-0/0")]);
    await transport.close();
  });
});
