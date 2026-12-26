/**
 * The socket of the plugin over the library, through the stand-in module of the tests and a server on this computer (plan §13, H14 P4). The
 * stand-in has the library's names and reaches no WhatsApp server: the server is the test's own, and nothing is paired.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LibraryModule, librarySocket } from "../../src/whatsapp/library-socket.ts";
import { libraryDirOf } from "../../src/whatsapp/loader.ts";
import type { RawMessage, WhatsAppSocket } from "../../src/whatsapp/socket.ts";
import { installStandIn } from "../support/standin-library.ts";
import { StandInServer } from "../support/whatsapp-server.ts";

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
  rmSync(home, { recursive: true, force: true });
});

/** A server on this computer, online, for one test. The stand-in is put into the library folder of the test's home, pointed at it. */
async function server(): Promise<StandInServer> {
  const made = await StandInServer.start();
  made.goOnline();
  servers.push(made);
  installStandIn(home, made.url);
  return made;
}

/** The module of the stand-in, read from the library folder of the test's home: the names are the library's. */
async function library(): Promise<LibraryModule> {
  const entry = pathToFileURL(join(libraryDirOf(home), "index.mjs")).href;
  return (await import(entry)) as unknown as LibraryModule;
}

/** One connection of the plugin over the stand-in: it is open when this returns. */
async function opened(): Promise<WhatsAppSocket> {
  const socket = librarySocket(await library(), {
    folder,
    note: () => undefined,
    ackWaitMs: 300,
  });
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
    const sent = await socket.sendMessage(JID, { text: "hx-quiet" }, { messageId: "hx-quiet-1" });
    expect(sent).toBe("uncertain");
    expect(made.sent.map((sent) => sent.id)).toEqual(["hx-quiet-1"]);
    expect(await socket.find("hx-quiet-1")).toBe("unknown");
  });

  it("a confirmation is kept over a restart: the next connection knows the message is there, and an unknown ID stays unknown", async () => {
    const made = await server();
    const first = await opened();
    expect(await first.sendMessage(JID, { text: "hx-keep" }, { messageId: "hx-keep-1" })).toBe(
      "delivered",
    );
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

  it("a message that waited on the server is passed on once at the start, and a new one after it", async () => {
    const made = await server();
    made.receive("a word that waited", { type: "append" });
    const seen: RawMessage[] = [];
    const socket = librarySocket(await library(), { folder, note: () => undefined });
    sockets.push(socket);
    socket.onRawMessage((raw) => seen.push(raw));
    await socket.connect();
    made.receive("a new word");
    await until(
      async () => seen.length,
      (count) => count > 1,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.map((raw) => raw.message)).toEqual([
      { conversation: "a word that waited" },
      { conversation: "a new word" },
    ]);
  });
});
