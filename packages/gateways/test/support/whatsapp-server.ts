/**
 * A small server on this computer that stands in for the WhatsApp side, for the tests of the library mode (plan §13, H14 P4). The library is
 * the stand-in module `whatsapp-standin.mjs`, which speaks HTTP with this server. Nothing here reaches WhatsApp, and no phone is paired: the
 * test gives the code's acceptance, the cut and the logout by its own calls.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const OWNER_JID = "15555550100@s.whatsapp.net";
/** The pairing code the server gives for any phone it accepts. */
export const PAIRING_CODE = "ABCD-1234";

export interface SentMessage {
  readonly id: string;
  readonly jid: string;
  readonly content: unknown;
}

interface Stored {
  readonly id: number;
  readonly name: string;
  readonly value: unknown;
}

const CLOSED = (statusCode: number) => ({
  connection: "close",
  lastDisconnect: { error: { output: { statusCode } } },
});

/** stands in: the servers of WhatsApp, which no test may reach. */
export class StandInServer {
  readonly #server: Server;
  #events: Stored[] = [];
  #head = 0;
  #online = false;
  /** How many connections have been made to the server: a connection starts from now, and its messages are the ones after its start. */
  connections = 0;
  /** The last event that a connection has really got. What came after it, before the next connection, came while the device was away. */
  #got = 0;
  /** What the account has sent, in order: the test reads it. */
  readonly sent: SentMessage[] = [];
  /** When true, a send is accepted but the server does not confirm it: the outbox must then say `unknown`. */
  silent = false;
  /** When true, the server takes a send and then says that it refuses the message, as WhatsApp does for a restricted account (463). */
  refusesAfter = false;
  /** When true, a send is refused by the server (HTTP 503). */
  refuseSends = false;
  /** How many sends the server has refused: a retry of the same reply is one more. */
  refusals = 0;
  /** How many devices the server knows: one counts when the library has said its last word about the pairing. */
  paired = 0;
  /** Phones that the server refuses to pair. */
  readonly refusedPhones = new Set<string>();
  /** The address of the server: the stand-in reads it from `STANDIN_SERVER`. */
  url = "";

  constructor() {
    this.#server = createServer((request, response) => {
      void this.#handle(request, response);
    });
  }

  static async start(): Promise<StandInServer> {
    const server = new StandInServer();
    await new Promise<void>((resolve) => server.#server.listen(0, "127.0.0.1", resolve));
    const { port } = server.#server.address() as AddressInfo;
    server.url = `http://127.0.0.1:${port}`;
    return server;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** The account is online: a connection that is made from now on opens. */
  goOnline(): void {
    this.#online = true;
  }

  /** The connection is cut by the network: the connection that is open closes with the code 428. */
  cut(): void {
    this.#push("connection.update", CLOSED(428));
  }

  /** The network is gone: the open connection closes, and no new one opens until `goOnline`. */
  goOffline(): void {
    this.#online = false;
    this.cut();
  }

  /** The account is logged out: the connection closes with the code 401, and the next one does not open. */
  logout(): void {
    this.#online = false;
    this.#push("connection.update", CLOSED(401));
  }

  /**
   * A message of the owner's chat arrives. Without a connection it waits, and the next connection gets it as `append`, as the library brings
   * what came while the device was away (Baileys 7.3.0, lib/Socket/messages-recv.js: a node with `offline`).
   */
  receive(
    text: string,
    options: {
      readonly id?: string;
      readonly type?: "notify" | "append";
      readonly key?: Readonly<Record<string, string>>;
    } = {},
  ): string {
    return this.bring({ conversation: text }, options);
  }

  /** A message of the owner's chat with any content that the library knows, not only a text. */
  bring(
    message: Readonly<Record<string, unknown>>,
    options: {
      readonly id?: string;
      readonly type?: "notify" | "append";
      /** Other addresses than the owner's phone number, as the library names them. */
      readonly key?: Readonly<Record<string, string>>;
    } = {},
  ): string {
    // Unique across the servers of one shop: the core keeps the IDs it has seen, so a new server must not repeat an old one.
    const id = options.id ?? `WA-${randomUUID()}`;
    this.#push("messages.upsert", {
      type: options.type ?? "notify",
      messages: [
        {
          key: { remoteJid: OWNER_JID, id, fromMe: false, ...options.key },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message,
        },
      ],
    });
    return id;
  }

  readonly #sounds = new Map<string, Uint8Array>();
  /** How many times a sound was loaded. */
  loads = 0;

  /** A voice note, of the owner unless `key` says another chat, whose sound lies on the server. One without `bytes` has none there any more. */
  receiveNote(bytes: Uint8Array | null, key?: Readonly<Record<string, string>>): string {
    const name = randomUUID();
    if (bytes !== null) this.#sounds.set(name, bytes);
    const audioMessage = {
      ptt: true,
      seconds: 2,
      mimetype: "audio/ogg; codecs=opus",
      url: `${this.url}/sounds/${name}`,
      directPath: `/sounds/${name}`,
      mediaKey: Buffer.alloc(32, 7).toString("base64"),
    };
    return this.bring({ audioMessage }, key === undefined ? {} : { key });
  }

  /** The phone shows the account's own message back, as an echo (`fromMe`): the text and the ID are the ones the account sent. */
  echo(id: string, text: string): void {
    this.#push("messages.upsert", {
      type: "notify",
      messages: [
        {
          key: { remoteJid: OWNER_JID, id, fromMe: true },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: text },
        },
      ],
    });
  }

  /** The word of the server about a message of ours: it has it, or it refuses it with this code. */
  confirm(id: string, error?: string): void {
    this.#push("ack", { id, class: "message", ...(error === undefined ? {} : { error }) });
  }

  /** The phone has taken the code: the connection gets its credentials. */
  acceptPairing(): void {
    this.#push("pair.accepted", { id: "15555550199:1@s.whatsapp.net" });
  }

  /** Every code that the device has shown for the phone to scan, in order: the test gives each text. */
  readonly qrs: string[] = [];

  /** The device shows a code for the phone to scan, as the library does when its code changes: the text is the one the test gives. */
  showQr(text: string): void {
    this.qrs.push(text);
    this.#push("pair.qr", { qr: text });
  }

  #push(name: string, value: unknown): void {
    this.#head += 1;
    this.#events.push({ id: this.#head, name, value });
  }

  #eventsAfter(since: number): { events: Stored[]; next: number } {
    if (since < 0) {
      this.connections += 1;
      // A new connection starts from now: it opens when the account is online, and is closed when it is not.
      const first = this.#online
        ? { id: 0, name: "connection.update", value: { connection: "open" } }
        : { id: 0, name: "connection.update", value: CLOSED(428) };
      const away = this.#online
        ? this.#events
            .filter((event) => event.id > this.#got && event.name === "messages.upsert")
            .map((event) => ({ ...event, value: { ...(event.value as object), type: "append" } }))
        : [];
      return { events: [first, ...away], next: this.#online ? this.#head : this.#got };
    }
    return { events: this.#events.filter((event) => event.id > since), next: this.#head };
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.url);
    const body = await readJson(request);
    if (request.method === "GET" && url.pathname === "/events") {
      const since = Number(url.searchParams.get("since") ?? "-1");
      // A connection waits a little for new events, so that it does not ask in a tight loop.
      let answer = this.#eventsAfter(since);
      for (let waited = 0; answer.events.length === 0 && waited < 250; waited += 10) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        answer = this.#eventsAfter(since);
      }
      // A program that was killed while it waited gets nothing: its events are for the next connection.
      if (request.socket.destroyed) return;
      this.#got = Math.max(this.#got, answer.next);
      return reply(response, 200, answer);
    }
    if (request.method === "GET" && url.pathname.startsWith("/sounds/")) {
      this.loads += 1;
      const bytes = this.#sounds.get(url.pathname.slice("/sounds/".length));
      if (bytes === undefined) return reply(response, 410, { error: "the sound is gone" });
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(bytes);
      return;
    }
    if (request.method === "POST" && url.pathname === "/send") {
      if (this.refuseSends) {
        this.refusals += 1;
        return reply(response, 503, { error: "the server refused the send" });
      }
      const id = String((body as { id?: unknown }).id ?? "");
      this.sent.push({
        id,
        jid: String((body as { jid?: unknown }).jid ?? ""),
        content: (body as { content?: unknown }).content,
      });
      if (this.refusesAfter) this.confirm(id, "463");
      else if (!this.silent) this.confirm(id);
      return reply(response, 200, { ok: true });
    }
    if (request.method === "POST" && url.pathname === "/paired") {
      this.paired += 1;
      this.#push("connection.update", CLOSED(515));
      return reply(response, 200, { ok: true });
    }
    if (request.method === "POST" && url.pathname === "/pair") {
      const phone = String((body as { phone?: unknown }).phone ?? "");
      if (this.refusedPhones.has(phone))
        return reply(response, 403, { error: "the phone is refused" });
      return reply(response, 200, { code: PAIRING_CODE });
    }
    return reply(response, 404, { error: "no such place" });
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text === "" ? {} : (JSON.parse(text) as unknown);
}

function reply(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}
