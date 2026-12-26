/**
 * What a phone can send besides a plain text (plan §13; R132): the contents are written as the library brings them (Baileys 7.3.0,
 * lib/Utils/messages.js: `normalizeMessageContent`). A person who sent something hears what became of it, and a signal of the phone is no
 * message. Each case is the real `gateway` process.
 */
import { describe, expect, it } from "vitest";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { libraryScene, sentWith } from "./support/library-scene.ts";

const STATUS = "Connections";
const CANNOT_READ = "I could not read this message";
const NOT_AN_EDIT = "I do not read a change of an earlier message";
const RUN = "Καλημέρα σου.";
const KEY = { remoteJid: "15555550100@s.whatsapp.net", id: "WA-EARLIER", fromMe: false };

describe("what a phone sends besides a plain text", () => {
  it("a picture, a file, music and a text that is too long are answered in one sentence each, and begin no task", async () => {
    const { shop, server, env } = await libraryScene();
    const gateway = await startGatewayProcess(shop, env);
    server.bring({ imageMessage: { mimetype: "image/jpeg", caption: "do what is written here" } });
    await expect.poll(() => sentWith(server, CANNOT_READ), { timeout: 60_000 }).toBe(1);
    server.bring({
      documentWithCaptionMessage: { message: { documentMessage: { fileName: "bill.pdf" } } },
    });
    await expect.poll(() => sentWith(server, CANNOT_READ), { timeout: 60_000 }).toBe(2);
    server.bring({ audioMessage: { ptt: false, seconds: 200 } });
    await expect.poll(() => sentWith(server, CANNOT_READ), { timeout: 60_000 }).toBe(3);
    server.receive("word ".repeat(5_000));
    await expect.poll(() => sentWith(server, CANNOT_READ), { timeout: 60_000 }).toBe(4);
    // The program is well after each of them, and no model was asked: the one played answer is still there.
    server.receive("Γεια σου, τι κάνεις;");
    await expect.poll(() => sentWith(server, RUN), { timeout: 60_000 }).toBe(1);
    expect(server.sent).toHaveLength(5);
    await gateway.stop();
  });

  it("a signal of the phone is no message: no answer, and no task", async () => {
    const { shop, server, env } = await libraryScene();
    const gateway = await startGatewayProcess(shop, env);
    server.bring({ reactionMessage: { key: KEY, text: "+" } });
    server.bring({ protocolMessage: { type: 0, key: KEY } });
    server.bring({ senderKeyDistributionMessage: { groupId: "g" } });
    server.bring({ pollUpdateMessage: { pollCreationMessageKey: KEY } });
    server.bring({ pinInChatMessage: { key: KEY, type: 1 }, messageContextInfo: {} });
    server.receive("/status");
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    // What came first is done first in a chat, so an answer to one of the signals would be here by now, or come with the next.
    server.receive("Γεια σου, τι κάνεις;");
    await expect.poll(() => sentWith(server, RUN), { timeout: 60_000 }).toBe(1);
    expect(server.sent).toHaveLength(2);
    await gateway.stop();
  });

  it("a text in a chat with disappearing messages is read like any other", async () => {
    const { shop, server, env } = await libraryScene();
    const gateway = await startGatewayProcess(shop, env);
    server.bring({
      ephemeralMessage: {
        message: { extendedTextMessage: { text: "/status", contextInfo: { expiration: 86_400 } } },
      },
    });
    await expect.poll(() => sentWith(server, STATUS), { timeout: 60_000 }).toBe(1);
    expect(server.sent).toHaveLength(1);
    await gateway.stop();
  });

  it("a change of an earlier message is not carried out, and the person is told to write it again", async () => {
    const { shop, server, env } = await libraryScene();
    const gateway = await startGatewayProcess(shop, env);
    // The kind is a number in the library, and the words come with it.
    server.bring({
      protocolMessage: { type: 14, key: KEY, editedMessage: { conversation: "/status" } },
    });
    await expect.poll(() => sentWith(server, NOT_AN_EDIT), { timeout: 60_000 }).toBe(1);
    server.bring({
      editedMessage: {
        message: {
          protocolMessage: { type: 14, key: KEY, editedMessage: { conversation: "/status" } },
        },
      },
    });
    await expect.poll(() => sentWith(server, NOT_AN_EDIT), { timeout: 60_000 }).toBe(2);
    server.bring({ secretEncryptedMessage: { targetMessageKey: KEY, secretEncType: 2 } });
    await expect.poll(() => sentWith(server, NOT_AN_EDIT), { timeout: 60_000 }).toBe(3);
    expect(server.sent).toHaveLength(3);
    await gateway.stop();
  });
});
