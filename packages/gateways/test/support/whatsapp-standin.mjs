/**
 * The stand-in for the WhatsApp library in the tests of the library mode (plan §13, H14 P4). It has the library's names: the default export
 * `makeWASocket`, `useMultiFileAuthState` and `DisconnectReason`. It speaks HTTP with the test's server, whose address is in `standin.json` next to
 * this file (the test writes it beside the copy), and nothing else: it reaches no WhatsApp server and pairs no phone.
 */
import { EventEmitter } from "node:events";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

// The address of the test's server: a data file next to this file, so that the program that starts the stand-in passes nothing on.
const { server: base } = JSON.parse(
  readFileSync(new URL("./standin.json", import.meta.url), "utf8"),
);

export const DisconnectReason = {
  connectionClosed: 428,
  connectionLost: 408,
  connectionReplaced: 440,
  loggedOut: 401,
};

export async function useMultiFileAuthState(folder) {
  // The library takes the file that it put beside when the one in its place is not there (lib/Utils/use-multi-file-auth-state.js:117).
  let creds = { registered: false };
  for (const name of ["creds.json.bak", "creds.json"]) {
    try {
      creds = JSON.parse(await readFile(join(folder, name), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const state = { creds, keys: { save: (name) => writeAsLibrary(join(folder, name), {}) } };
  return {
    state,
    saveCreds: async () => writeAsLibrary(join(folder, "creds.json"), state.creds),
  };
}

/** The library writes each file beside, keeps the old one as `.bak`, and gives no rights of its own (lib/Utils/use-multi-file-auth-state.js:127). */
function writeAsLibrary(file, value) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  try {
    renameSync(file, `${file}.bak`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  renameSync(`${file}.tmp`, file);
}

/** The sound of a message: the library loads it from the address in the message and opens it with its key (lib/Utils/messages.js:1075). */
export async function downloadMediaMessage(message, type, { options }) {
  const { url, mediaKey } = message.message.audioMessage;
  if (type !== "stream" || !(mediaKey instanceof Uint8Array) || mediaKey.length !== 32)
    throw new Error("the key of the sound is not here");
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`the server gave no sound (${response.status})`);
  return Readable.fromWeb(response.body);
}

export default function makeWASocket(config) {
  const events = new EventEmitter();
  const frames = new EventEmitter();
  const creds = config.auth.creds;
  let stopped = false;
  let askedByNumber = false;
  let cursor = -1;

  /**
   * The phone has taken the code. With a phone number the library first sets `registered` and asks the server to go on; then, for both kinds of
   * code, the account comes, and only the library's last word makes the device known. The server closes the connection after it (code 515).
   */
  const accepted = async (id) => {
    if (askedByNumber) {
      creds.registered = true;
      events.emit("creds.update", {});
      await new Promise((done) => setTimeout(done, 100));
    }
    if (stopped) return;
    creds.me = { id };
    creds.account = { details: "c3RhbmQtaW4=" };
    events.emit("creds.update", {});
    events.emit("connection.update", { isNewLogin: true, qr: undefined });
    await new Promise((done) => setTimeout(done, 100));
    if (!stopped) await fetch(`${base}/paired`, { method: "POST" });
  };

  const deliver = (name, value) => {
    // The library emits a new code as `connection.update` with the text in `qr` (lib/Socket/socket.js:1204).
    if (name === "pair.qr") {
      events.emit("connection.update", { qr: value.qr });
      return;
    }
    if (name === "pair.accepted") {
      void accepted(value.id);
      return;
    }
    // The word of the server about one of our messages is a frame, and no event (lib/Socket/messages-recv.js:2610).
    if (name === "ack") {
      frames.emit("CB:ack,class:message", { attrs: value });
      return;
    }
    // The key of a sound is bytes in the library, and a text on the way from the test's server.
    for (const one of value?.messages ?? []) {
      const audio = one.message?.audioMessage;
      if (audio?.mediaKey) audio.mediaKey = Buffer.from(audio.mediaKey, "base64");
    }
    // Each message moves the keys of its sender on, and the library keeps them in a file of the session.
    if (name === "messages.upsert") config.auth.keys.save?.("session-15555550100.0.json");
    events.emit(name, value);
    if (name === "connection.update" && value.connection === "close") stopped = true;
  };

  const poll = async () => {
    while (!stopped) {
      let answer;
      try {
        const response = await fetch(`${base}/events?since=${cursor}`);
        answer = await response.json();
      } catch {
        // The server is gone: the connection is lost, as a network would lose it.
        stopped = true;
        events.emit("connection.update", {
          connection: "close",
          lastDisconnect: { error: { output: { statusCode: 408 } } },
        });
        return;
      }
      cursor = answer.next;
      for (const event of answer.events) deliver(event.name, event.value);
    }
  };
  setTimeout(() => void poll(), 0);

  return {
    ev: { on: (name, handler) => events.on(name, handler) },
    ws: { on: (name, handler) => frames.on(name, handler) },
    sendMessage: async (jid, content, options) => {
      const response = await fetch(`${base}/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: options.messageId, jid, content }),
      });
      if (!response.ok) throw new Error(`the server refused the send (${response.status})`);
      // The library gives its own copy of what it has written to the network (lib/Socket/messages-send.js:1882).
      const key = { remoteJid: jid, id: options.messageId, fromMe: true };
      const copy = { key, message: { conversation: content.text ?? "" } };
      process.nextTick(() => events.emit("messages.upsert", { type: "append", messages: [copy] }));
    },
    requestPairingCode: async (phone) => {
      // The library keeps the number at once, before anybody has taken the code (lib/Socket/socket.js:1080).
      askedByNumber = true;
      creds.me = { id: `${phone}@s.whatsapp.net`, name: "~" };
      events.emit("creds.update", {});
      const response = await fetch(`${base}/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      if (!response.ok) throw new Error(`the server refused the phone (${response.status})`);
      return (await response.json()).code;
    },
    end: () => {
      stopped = true;
    },
  };
}
