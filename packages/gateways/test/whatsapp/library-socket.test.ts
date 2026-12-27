/**
 * The socket of the plugin over the library (plan §13, R56). The library is a stand-in with the real names of Baileys 7.3.0 (the names that the
 * adapter uses, read in docs/guides/WHATSAPP.md): it is given to the adapter as a parameter, and no real library is loaded. Nothing connects to a
 * phone; the stand-in's events are emitted by the test.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayError } from "../../src/core/errors.ts";
import { type InboundMessage, partKey } from "../../src/core/types.ts";
import { type LibraryModule, librarySocket } from "../../src/whatsapp/library-socket.ts";
import { TRAITS } from "../../src/whatsapp/outgoing.ts";
import { type RawMessage, SocketTransport } from "../../src/whatsapp/socket.ts";
import { pairedCredentials } from "../support/standin-library.ts";

type Handler = (value: unknown) => void;
/** The frame with the word of the server about one of our messages (lib/Socket/messages-recv.js:2610). */
const ACK = "CB:ack,class:message";

/**
 * One socket: its events are emitted by the test, and what it sends is kept.
 * stands in: the WhatsApp library, which is not installed here and which only the owner may connect.
 */
class FakeSocket {
  readonly handlers = new Map<string, Handler[]>();
  readonly sent: { jid: string; content: unknown; messageId: string | undefined }[] = [];
  readonly ev: { on(event: string, handler: Handler): void };
  /** The frames of the server come over the same list of handlers: no event of the library has the name of a frame. */
  readonly ws: { on(event: string, handler: Handler): void };
  /** What the server says about each message that is sent to it. */
  answer: "takes" | "refuses" | "says nothing" = "takes";
  ended = false;
  readonly config: { readonly auth: unknown; readonly logger: { level?: unknown } };
  constructor(config: { readonly auth: unknown; readonly logger: { level?: unknown } }) {
    this.config = config;
    this.ev = {
      on: (event, handler) => {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
      },
    };
    this.ws = this.ev;
  }
  emit(event: string, value: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(value);
  }
  async sendMessage(
    jid: string,
    content: unknown,
    options?: { messageId?: string },
  ): Promise<unknown> {
    this.sent.push({ jid, content, messageId: options?.messageId });
    const attrs = { id: options?.messageId, class: "message" };
    if (this.answer !== "says nothing")
      setTimeout(() =>
        this.emit(ACK, { attrs: this.answer === "takes" ? attrs : { ...attrs, error: "463" } }),
      );
    // The library gives its own copy of the message as `append`, whether the server takes it or not.
    this.emit("messages.upsert", {
      type: "append",
      messages: [
        { key: { remoteJid: jid, id: options?.messageId, fromMe: true }, message: content },
      ],
    });
    return {};
  }
  end(): void {
    this.ended = true;
  }
}

/**
 * The module: the names of the library, and a session file that it reads as JSON, as the real one does.
 * stands in: the WhatsApp library, which is not installed here and which only the owner may connect.
 */
function standIn(): { library: LibraryModule; made: FakeSocket[] } {
  const made: FakeSocket[] = [];
  // stands in: the WhatsApp library, with the names that the channel uses of it.
  const library = {
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
    useMultiFileAuthState: async (folder: string) => {
      const creds = JSON.parse(readFileSync(join(folder, "creds.json"), "utf8")) as {
        registered: boolean;
      };
      return {
        state: { creds },
        saveCreds: async () => {
          writeFileSync(join(folder, "creds.json"), JSON.stringify(creds));
        },
      };
    },
    // The sound of a note is its address here, so that a test sees which note was loaded.
    downloadMediaMessage: async (message: { message: { audioMessage: { url: string } } }) =>
      Readable.from([Buffer.from(message.message.audioMessage.url)]),
    default: (config: { auth: unknown; logger: unknown }) => {
      const socket = new FakeSocket(config as FakeSocket["config"]);
      made.push(socket);
      return socket;
    },
  };
  return { library: library as unknown as LibraryModule, made };
}

let home: string;
let folder: string;
let notes: string[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-socket-"));
  folder = join(home, "gateways", "whatsapp", "session");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  notes = [];
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** A paired session file with the given rights. */
function session(paired: boolean, mode = 0o600, text?: string): void {
  writeFileSync(
    join(folder, "creds.json"),
    text ?? JSON.stringify(paired ? pairedCredentials("15555550199") : { registered: false }),
  );
  // The mode of `writeFileSync` applies only to a new file, so the rights are set after the write.
  chmodSync(join(folder, "creds.json"), mode);
}

/** The code of the error that a call throws, or undefined when it throws none. */
async function codeOf(call: () => unknown): Promise<string | undefined> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error instanceof GatewayError ? error.code : `not ours: ${String(error)}`;
  }
}

const notify = (id: string, text: string, fromMe = false) => ({
  type: "notify",
  messages: [
    {
      key: { remoteJid: "15555550101@s.whatsapp.net", id, fromMe },
      messageTimestamp: 1_800_000_000,
      message: { conversation: text },
    },
  ],
});

const closed = (statusCode: number) => ({
  connection: "close",
  lastDisconnect: { error: { output: { statusCode } } },
});

describe("the socket over the library, with a stand-in that has the library's names", () => {
  it("a session folder that is not gateways/whatsapp/session is refused before the library is called", async () => {
    const { library, made } = standIn();
    const code = await codeOf(() =>
      librarySocket(library, { folder: join(home, "elsewhere"), note: (line) => notes.push(line) }),
    );
    expect(code).toBe("ERR_SESSION_PLACE");
    expect(made).toHaveLength(0);
  });

  it("no session file: a sentence with the next step, and no device is made", async () => {
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    expect(await codeOf(() => socket.connect())).toBe("ERR_NO_SESSION");
    expect(made).toHaveLength(0);
    expect(() => statSync(join(folder, "creds.json"))).toThrow();
  });

  it("a session that is not paired is refused, and the library makes no device with it", async () => {
    session(false);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    expect(await codeOf(() => socket.connect())).toBe("ERR_NO_SESSION");
    expect(made).toHaveLength(0);
  });

  it("a session folder that others can open is refused, and the library does not open it", async () => {
    session(true);
    chmodSync(folder, 0o755);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    expect(await codeOf(() => socket.connect())).toBe("ERR_SESSION_RIGHTS");
    expect(notes.some((line) => line.includes("creds.json"))).toBe(false);
    expect(made).toHaveLength(0);
  });

  it("a session file that is broken is refused by its code, and the owner is told to pair again at the terminal", async () => {
    session(true, 0o600, "{ not json");
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    expect(await codeOf(() => socket.connect())).toBe("ERR_SESSION_BROKEN");
    expect(made).toHaveLength(0);
  });

  it("a paired session is opened with mode 0700 for the folder and 0600 for its files, also for one that the library wrote with ordinary rights", async () => {
    session(true, 0o644);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "creds.json")).mode & 0o777).toBe(0o600);
    expect(made[0]?.config.logger).toMatchObject({ level: "silent" });
  });

  it("the connection is kept in a file of the plugin with the process that has it: open says connected, a close says not, and the file is private", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    const file = join(dirname(folder), "connection.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      connected: true,
      pid: process.pid,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    made[0]?.emit("connection.update", closed(428));
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ connected: false });
    await socket.close();
  });

  it("connect waits for the open connection, and gives up with a limit", async () => {
    session(true);
    const { library } = standIn();
    const socket = librarySocket(library, {
      folder,
      note: (line) => notes.push(line),
      openWaitMs: 50,
    });
    expect(await codeOf(() => socket.connect())).toBe("ERR_CONNECT_TIMEOUT");
  });

  it("a closed connection is opened again, with longer pauses; logged out is not opened again, and the session stays", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    made[0]?.emit("connection.update", closed(428));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(made).toHaveLength(2);
    made[1]?.emit("connection.update", closed(428));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(made).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(made).toHaveLength(3);
    made[2]?.emit("connection.update", { connection: "open" });
    made[2]?.emit("connection.update", closed(401));
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(made).toHaveLength(3);
    expect(readFileSync(join(folder, "creds.json"), "utf8")).toBe(
      JSON.stringify(pairedCredentials("15555550199")),
    );
    expect(notes.some((line) => line.includes("logged out") && line.includes("pair again"))).toBe(
      true,
    );
    await socket.close();
  }, 20_000);

  it("a message is sent under the ID that we chose, and a send while the account is not connected is refused", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    await socket.sendMessage(
      "15555550101@s.whatsapp.net",
      { text: "hello" },
      { messageId: "hx-ab12" },
    );
    expect(made[0]?.sent).toEqual([
      { jid: "15555550101@s.whatsapp.net", content: { text: "hello" }, messageId: "hx-ab12" },
    ]);
    made[0]?.emit("connection.update", closed(428));
    expect(
      await codeOf(() =>
        socket.sendMessage(
          "15555550101@s.whatsapp.net",
          { text: "again" },
          { messageId: "hx-ab13" },
        ),
      ),
    ).toBe("ERR_CHANNEL_DOWN");
    // Nothing may be begun without a connection, so the account cannot even be asked.
    expect(await codeOf(() => socket.find("hx-ab13"))).toBe("ERR_CHANNEL_DOWN");
    expect(await socket.find("hx-ab12")).toBe("present");
    await socket.close();
  });

  it("a send is done with the word of the server: taken, refused, or nothing in time, and the library's own copy proves nothing", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, {
      folder,
      note: (line) => notes.push(line),
      ackWaitMs: 200,
    });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    const to = "15555550101@s.whatsapp.net";
    const send = (messageId: string) => socket.sendMessage(to, { text: "a word" }, { messageId });
    const server = made[0] as FakeSocket;
    expect(await send("hx-taken")).toBe("delivered");
    expect(await socket.find("hx-taken")).toBe("present");
    server.answer = "refuses";
    expect(await send("hx-refused")).toBe("refused");
    expect(await socket.find("hx-refused")).toBe("unknown");
    server.answer = "says nothing";
    expect(await send("hx-quiet")).toBe("uncertain");
    expect(await socket.find("hx-quiet")).toBe("unknown");
    // The word comes late: from then on the account can say it.
    server.emit(ACK, { attrs: { id: "hx-quiet", class: "message" } });
    expect(await socket.find("hx-quiet")).toBe("present");
    await socket.close();
  });

  it("the library's own copy is no echo: a part that the server has not taken, or has refused, is never taken for one that is there", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, {
      folder,
      note: (line) => notes.push(line),
      ackWaitMs: 200,
    });
    const transport = new SocketTransport({ socket, account: "15555550199", traits: TRAITS });
    const opening = transport.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    const server = made[0] as FakeSocket;
    const part = (idempotency_key: string) => ({
      ...{ channel: "whatsapp", chat_id: "15555550101", idempotency_key },
      parts: ["the lines of a change"],
    });
    server.answer = "says nothing";
    expect(await transport.send(part("hx-quiet"), 0)).toBe("uncertain");
    expect(await transport.lookup(partKey(part("hx-quiet"), 0))).toBe("unknown");
    server.answer = "refuses";
    expect(await transport.send(part("hx-refused"), 0)).toBe("refused");
    expect(await transport.lookup(partKey(part("hx-refused"), 0))).toBe("unknown");
    server.answer = "takes";
    expect(await transport.send(part("hx-taken"), 0)).toBe("delivered");
    expect(await transport.lookup(partKey(part("hx-taken"), 0))).toBe("present");
    await transport.close();
  });

  it("a session that cannot be read when the connection is opened again is tried again and again, and the reason is told once", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    session(true, 0o600, "{ not json");
    made[0]?.emit("connection.update", closed(428));
    await expect
      .poll(() => notes.filter((line) => line.includes("ERR_SESSION_BROKEN")), { timeout: 5_000 })
      .toHaveLength(1);
    session(true);
    await expect.poll(() => made.length, { timeout: 10_000 }).toBe(2);
    expect(notes.filter((line) => line.includes("ERR_SESSION_BROKEN"))).toHaveLength(1);
    await socket.close();
  }, 20_000);

  it("a message that came while nobody was connected is passed on too, history is not, and only the fields that RawMessage names", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const got: RawMessage[] = [];
    socket.onRawMessage((raw) => got.push(raw));
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    // The library gives old history with an event of its own, and what waited on the server as an upsert of the type `append`.
    made[0]?.emit("messaging-history.set", { messages: notify("WA-OLD", "old").messages });
    expect(got).toHaveLength(0);
    made[0]?.emit("messages.upsert", { ...notify("WA-WAITED", "while away"), type: "append" });
    expect(got.map((raw) => raw.message)).toEqual([{ conversation: "while away" }]);
    got.length = 0;
    made[0]?.emit("messages.upsert", {
      type: "notify",
      messages: [
        {
          key: { remoteJid: "15555550101@s.whatsapp.net", id: "WA-NEW", fromMe: false },
          messageTimestamp: 1_800_000_001,
          pushName: "not for us",
          verifiedBizName: "not for us",
          message: { conversation: "hello", imageMessage: { url: "not for us" } },
        },
      ],
    });
    expect(got).toEqual([
      {
        key: { remoteJid: "15555550101@s.whatsapp.net", id: "WA-NEW", fromMe: false },
        messageTimestamp: 1_800_000_001,
        message: { conversation: "hello" },
      },
    ]);
    await socket.close();
  });

  it("what a stranger sends pushes out no voice note of the owner, takes the place of none, and is not kept", async () => {
    session(true);
    const { library, made } = standIn();
    const owner = "15555550100@s.whatsapp.net";
    const socket = librarySocket(library, {
      folder,
      note: (line) => notes.push(line),
      keepsNoteOf: (raw) => raw.key.remoteJid === owner,
    });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    const voice = (remoteJid: string, id: string, url: string) => ({
      key: { remoteJid, id, fromMe: false },
      messageTimestamp: 1_800_000_000,
      message: { audioMessage: { ptt: true, url, mediaKey: new Uint8Array(32) } },
    });
    const stranger = "15555550177@s.whatsapp.net";
    made[0]?.emit("messages.upsert", { type: "notify", messages: [voice(owner, "V-1", "owner")] });
    // More notes than the file keeps, the same ID as the owner's note, and one that alone is larger than the file may be.
    made[0]?.emit("messages.upsert", {
      type: "notify",
      messages: [
        ...Array.from({ length: 501 }, (_, n) => voice(stranger, `S-${n}`, "stranger")),
        voice(stranger, "V-1", "stranger"),
        voice(stranger, "S-LONG", "x".repeat(17 * 1024 * 1024)),
      ],
    });
    const sound = await socket.loadNote("V-1", 1_000);
    expect(Buffer.from(sound).toString()).toBe("owner");
    expect(await codeOf(() => socket.loadNote("S-500", 1_000))).toBe("ERR_NOTE_UNKNOWN");
    expect(readFileSync(join(dirname(folder), "notes.json"), "utf8")).not.toContain("stranger");
    await socket.close();
  });

  it("a note of the owner whose address is far too long is not kept, and the notes before it stay", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, {
      folder,
      note: () => undefined,
      keepsNoteOf: () => true,
    });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    for (const [id, url] of [
      ["V-1", "short"],
      ["V-2", "x".repeat(17 * 1024 * 1024)],
    ] as const)
      made[0]?.emit("messages.upsert", {
        type: "notify",
        messages: [
          {
            key: { remoteJid: "15555550100@s.whatsapp.net", id, fromMe: false },
            message: { audioMessage: { ptt: true, url, mediaKey: new Uint8Array(32) } },
          },
        ],
      });
    expect(Buffer.from(await socket.loadNote("V-1", 1_000)).toString()).toBe("short");
    expect(await codeOf(() => socket.loadNote("V-2", 1_000))).toBe("ERR_NOTE_UNKNOWN");
    await socket.close();
  });

  it("whatever comes in the wrapper of an edit is an edit: its words are not taken for new ones", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const got: RawMessage[] = [];
    socket.onRawMessage((raw) => got.push(raw));
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    const words = { conversation: "approve SIS-1 AB12-CD34" };
    const edits = [
      { editedMessage: { message: words } },
      { ephemeralMessage: { message: { editedMessage: { message: words } } } },
      { editedMessage: { message: { extendedTextMessage: { text: words.conversation } } } },
      { editedMessage: { message: { audioMessage: { ptt: true } } } },
      { editedMessage: { message: { protocolMessage: { type: 14, editedMessage: words } } } },
    ];
    for (const [index, message] of edits.entries())
      made[0]?.emit("messages.upsert", {
        type: "notify",
        messages: [{ ...notify(`WA-E${index}`, "").messages[0], message }],
      });
    expect(got.map((raw) => raw.message)).toEqual(edits.map(() => ({ isEdit: true })));
    // What only wraps a content is still read.
    made[0]?.emit("messages.upsert", {
      type: "notify",
      messages: [
        { ...notify("WA-W", "").messages[0], message: { ephemeralMessage: { message: words } } },
      ],
    });
    expect(got.at(-1)?.message).toEqual(words);
    await socket.close();
  });

  describe("the owner's chat under a @lid address, with the phone number beside it", () => {
    const LID = "200000000000001@lid";
    const PHONE = "15555550100@s.whatsapp.net";
    /** One message of the owner in each form that names both addresses, by every name that the library has had for the second one. */
    const both = [
      { remoteJid: LID, participant: PHONE },
      { remoteJid: PHONE, participant: LID },
      ...["remoteJidAlt", "participantAlt", "senderPn", "participantPn"].map((name) => ({
        remoteJid: LID,
        [name]: PHONE,
      })),
      ...["remoteJidAlt", "participantAlt", "senderLid", "participantLid"].map((name) => ({
        remoteJid: PHONE,
        [name]: LID,
      })),
    ];

    /** Gives the messages to the socket of the plugin, and what the transport of the channel makes of them. */
    async function taken(aliases: ReadonlyMap<string, string>) {
      session(true);
      const { library, made } = standIn();
      const socket = librarySocket(library, { folder, note: () => undefined });
      const transport = new SocketTransport({
        socket,
        account: "15555550199",
        traits: { counts: "characters", most: 4000, settle_ms: 60_000 },
        aliases,
      });
      const handed: InboundMessage[] = [];
      const told: unknown[] = [];
      transport.onMessage((message) => {
        handed.push(message);
      });
      transport.onFailure((error) => told.push(error));
      const opening = transport.connect();
      await new Promise((resolve) => setTimeout(resolve, 10));
      made[0]?.emit("connection.update", { connection: "open" });
      await opening;
      const told_after: number[] = [];
      for (const [index, addresses] of both.entries()) {
        made[0]?.emit("messages.upsert", {
          type: "notify",
          messages: [
            {
              key: { id: `WA-B${index}`, fromMe: false, ...addresses },
              messageTimestamp: 1_800_000_000,
              message: { conversation: "/status" },
            },
          ],
        });
        told_after.push(told.length);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      await transport.close();
      return { handed, told, told_after };
    }

    it("with the owner's alias the two are one person, in every form, and nothing is told", async () => {
      const { handed, told } = await taken(new Map([["lid:200000000000001", "15555550100"]]));
      expect(handed.map(({ sender_id, chat_id }) => [sender_id, chat_id])).toEqual(
        both.map(() => ["15555550100", "15555550100"]),
      );
      expect(told).toEqual([]);
    });

    it("without an alias nobody has said that they are one person: a @lid chat gets no rights of the number beside it, and each one is told without a number", async () => {
      const { handed, told, told_after } = await taken(new Map());
      // Who wrote is the address of the chat. The number beside it gives a `@lid` no rights, and an address that the owner knows loses none.
      expect(handed.map(({ sender_id, chat_id }) => [sender_id, chat_id])).toEqual([
        ...["remoteJidAlt", "participantAlt", "senderPn", "participantPn"].map(() => [
          "lid:200000000000001",
          "lid:200000000000001",
        ]),
        ...["remoteJidAlt", "participantAlt", "senderLid", "participantLid"].map(() => [
          "15555550100",
          "15555550100",
        ]),
      ]);
      expect(told_after).toEqual([1, 2, 3, 4, 5, 6, 6, 6, 6, 6]);
      for (const error of told) {
        expect(error).toMatchObject({ code: "ERR_LID_WITHOUT_ALIAS" });
        expect(String(error)).toContain("aliases");
        expect(String(error)).not.toMatch(/\d/u);
      }
    });
  });

  it("our message is confirmed when the account has it, and the confirmation is kept over a restart; an unknown one is unknown", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    expect(await socket.find("hx-ab12")).toBe("unknown");
    made[0]?.emit("messages.upsert", notify("hx-ab12", "sent by us", true));
    made[0]?.emit("messages.update", [{ key: { id: "hx-cd34" }, update: { status: 2 } }]);
    expect(await socket.find("hx-ab12")).toBe("present");
    expect(await socket.find("hx-cd34")).toBe("present");
    expect(await socket.find("hx-zz99")).toBe("unknown");
    await socket.close();
    // A restart: a new socket of the same folder knows what the old one learned.
    const again = librarySocket(library, { folder, note: (line) => notes.push(line) });
    expect(await again.find("hx-ab12")).toBe("present");
    expect(await codeOf(() => again.find("WA-foreign"))).toBe("ERR_CHANNEL_DOWN");
  });

  it("the lines of the log hold no text of a message, no number and no key", async () => {
    session(true);
    const { library, made } = standIn();
    const socket = librarySocket(library, { folder, note: (line) => notes.push(line) });
    const opening = socket.connect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    made[0]?.emit("connection.update", { connection: "open" });
    await opening;
    made[0]?.emit("messages.upsert", notify("WA-SECRET-7731", "secret words 7731"));
    made[0]?.emit("connection.update", closed(428));
    await socket.close();
    expect(notes.length).toBeGreaterThan(0);
    for (const line of notes) {
      expect(line).not.toMatch(/\d/u);
      expect(line).not.toMatch(/@|secret|WA-/u);
    }
  });
});
