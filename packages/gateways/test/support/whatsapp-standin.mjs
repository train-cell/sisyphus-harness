/**
 * The stand-in for the WhatsApp library in the tests of the library mode (plan §13, H14 P4). It has the library's names: the default export
 * `makeWASocket`, `useMultiFileAuthState` and `DisconnectReason`. It speaks HTTP with the test's server, whose address is in `standin.json` next to
 * this file (the test writes it beside the copy), and nothing else: it reaches no WhatsApp server and pairs no phone.
 */
import { EventEmitter } from "node:events";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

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

export default function makeWASocket(config) {
  const events = new EventEmitter();
  const frames = new EventEmitter();
  const creds = config.auth.creds;
  let stopped = false;
  let cursor = -1;

  const deliver = (name, value) => {
    // The library emits a new code as `connection.update` with the text in `qr` (lib/Socket/socket.js:1204).
    if (name === "pair.qr") {
      events.emit("connection.update", { qr: value.qr });
      return;
    }
    if (name === "pair.accepted") {
      creds.registered = true;
      creds.me = { id: value.id };
      events.emit("creds.update", {});
      return;
    }
    // The word of the server about one of our messages is a frame, and no event (lib/Socket/messages-recv.js:2610).
    if (name === "ack") {
      frames.emit("CB:ack,class:message", { attrs: value });
      return;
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
