/**
 * The socket of the plugin over the library, through the stand-in module of the tests and a server on this computer (plan §13, H14 P4). The
 * stand-in has the library's names and reaches no WhatsApp server: the server is the test's own, and nothing is paired.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LibraryModule, librarySocket } from "../../src/whatsapp/library-socket.ts";
import type { RawMessage, WhatsAppSocket } from "../../src/whatsapp/socket.ts";
import { StandInServer } from "../support/whatsapp-server.ts";

const STANDIN = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "../support/whatsapp-standin.mjs"),
).href;
const JID = "15555550100@s.whatsapp.net";

let home: string;
let folder: string;
let servers: StandInServer[] = [];
const sockets: WhatsAppSocket[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-standin-"));
  folder = join(home, "gateways", "whatsapp", "session");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "creds.json");
  writeFileSync(
    file,
    JSON.stringify({ registered: true, me: { id: "15555550199:1@s.whatsapp.net" } }),
    { mode: 0o600 },
  );
  chmodSync(file, 0o600);
  servers = [];
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) await socket.close();
  for (const server of servers) await server.close();
  delete process.env.STANDIN_SERVER;
  rmSync(home, { recursive: true, force: true });
});

/** A server on this computer, online, for one test. */
async function server(): Promise<StandInServer> {
  const made = await StandInServer.start();
  made.goOnline();
  servers.push(made);
  process.env.STANDIN_SERVER = made.url;
  return made;
}

/** The module of the stand-in, as a library: the names are the library's. */
async function library(): Promise<LibraryModule> {
  return (await import(STANDIN)) as unknown as LibraryModule;
}

/** One connection of the plugin over the stand-in: it is open when this returns. */
async function opened(): Promise<WhatsAppSocket> {
  const socket = librarySocket(await library(), { folder, note: () => undefined });
  sockets.push(socket);
  await socket.connect();
  return socket;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let i = 0; i < 200 && !done(value); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    value = await read();
  }
  return value;
}

describe("the socket over the stand-in library and its server", () => {
  it("a send that the server does not confirm is unknown, and never present", async () => {
    const made = await server();
    made.silent = true;
    const socket = await opened();
    await socket.sendMessage(JID, { text: "hx-quiet" }, { messageId: "hx-quiet-1" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(made.sent.map((sent) => sent.id)).toEqual(["hx-quiet-1"]);
    expect(await socket.find("hx-quiet-1")).toBe("unknown");
  });

  it("a confirmation is kept over a restart: the next connection knows the message is there, and an unknown ID stays unknown", async () => {
    const made = await server();
    const first = await opened();
    await first.sendMessage(JID, { text: "hx-keep" }, { messageId: "hx-keep-1" });
    expect(
      await until(
        () => first.find("hx-keep-1"),
        (value) => value === "present",
      ),
    ).toBe("present");
    await first.close();
    // A new connection, as after a restart of the process: the confirmation is read from the file of the plugin.
    made.silent = true;
    const second = await opened();
    expect(await second.find("hx-keep-1")).toBe("present");
    expect(await second.find("hx-never-sent")).toBe("unknown");
  });

  it("history that the library gives at the start is not answered, and a new message is", async () => {
    const made = await server();
    made.receive("the history of the past", { type: "append" });
    const seen: RawMessage[] = [];
    const socket = librarySocket(await library(), { folder, note: () => undefined });
    sockets.push(socket);
    socket.onRawMessage((raw) => seen.push(raw));
    await socket.connect();
    made.receive("a new word");
    await until(
      async () => seen.length,
      (count) => count > 0,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.map((raw) => raw.message)).toEqual([{ conversation: "a new word" }]);
  });
});
