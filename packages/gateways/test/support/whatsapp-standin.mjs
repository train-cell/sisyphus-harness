/**
 * The stand-in for the WhatsApp library in the tests of the library mode (plan §13, H14 P4). It has the library's names: the default export
 * `makeWASocket`, `useMultiFileAuthState` and `DisconnectReason`. It speaks HTTP with the test's server, whose address is in `standin.json` next to
 * this file (the test writes it beside the copy), and nothing else: it reaches no WhatsApp server and pairs no phone.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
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
  let creds = { registered: false };
  try {
    creds = JSON.parse(await readFile(join(folder, "creds.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const state = { creds, keys: {} };
  return {
    state,
    saveCreds: async () => {
      await writeFile(join(folder, "creds.json"), JSON.stringify(state.creds));
    },
  };
}

export default function makeWASocket(config) {
  const events = new EventEmitter();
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
    sendMessage: async (jid, content, options) => {
      const response = await fetch(`${base}/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: options.messageId, jid, content }),
      });
      if (!response.ok) throw new Error(`the server refused the send (${response.status})`);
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
