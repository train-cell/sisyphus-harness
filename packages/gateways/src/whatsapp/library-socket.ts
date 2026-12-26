/**
 * The WhatsApp socket of the plugin, made from the library (plan §13, R56). The library is a parameter: the program gives the real module only
 * when the switch is on and the owner has it installed, and a test gives a module of its own. The shapes below are Baileys 7.3.0, read in
 * `docs/guides/WHATSAPP.md` (the file and line of each one are there). Nothing here pairs a device: a missing session is a sentence, not a pairing.
 */
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { OWN_ID_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import type { LookupResult } from "../core/types.ts";
import type { OutgoingContent } from "./outgoing.ts";
import type { RawContent, RawContext, RawMessage, WhatsAppSocket } from "./socket.ts";

/** `makeWASocket` and its helpers, as the library exports them (lib/Socket/index.d.ts:2, lib/Utils/use-multi-file-auth-state.d.ts:39). */
export interface LibraryModule {
  readonly default: (config: LibraryConfig) => LibrarySocket;
  readonly useMultiFileAuthState: (folder: string) => Promise<LibraryAuth>;
  /** lib/Types/index.d.ts:39. Only the two codes that the plugin reads. */
  readonly DisconnectReason: { readonly loggedOut: number; readonly connectionReplaced: number };
}

export interface LibraryAuth {
  /** `creds.registered` (lib/Types/Auth.d.ts:69): false until a device is paired. */
  readonly state: { readonly creds: { readonly registered: boolean }; readonly keys?: unknown };
  readonly saveCreds: () => Promise<void>;
}

/** The config that the plugin gives: a silent logger, no history, and no online mark (lib/Types/Socket.d.ts:106, :142, :166). */
export interface LibraryConfig {
  readonly auth: LibraryAuth["state"];
  readonly logger: unknown;
  readonly markOnlineOnConnect: boolean;
  readonly syncFullHistory: boolean;
}

/** The events of the socket that the plugin reads (lib/Types/Events.d.ts:19, :83, :69). */
export interface LibrarySocket {
  readonly ev: { on(event: string, handler: (value: never) => void): void };
  /** lib/Socket/messages-send.d.ts:79; the `messageId` option is lib/Types/Message.d.ts:399. */
  sendMessage(
    jid: string,
    content: OutgoingContent,
    options?: { messageId?: string },
  ): Promise<unknown>;
  /** lib/Socket/socket.d.ts:52: the code that the phone takes, for its phone number. */
  requestPairingCode(phoneNumber: string, customPairingCode?: string): Promise<string>;
  end(error: Error | undefined): void;
}

interface ConnectionUpdate {
  readonly connection?: "open" | "close" | "connecting";
  /** A Boom error: `output.statusCode` is the code (lib/Types/Socket.d.ts:248). */
  readonly lastDisconnect?: {
    readonly error?: { readonly output?: { readonly statusCode?: number } };
  };
}

interface UpsertEvent {
  /** `append` for what came while this device was not connected (lib/Socket/messages-recv.js:2343), `notify` for what comes now. */
  readonly type: "append" | "notify";
  readonly messages: readonly LibraryMessage[];
}

interface LibraryMessage {
  readonly key: {
    readonly remoteJid?: string | null;
    readonly id?: string | null;
    readonly fromMe?: boolean | null;
    readonly participant?: string | null;
  };
  readonly messageTimestamp?: number | { toNumber(): number } | null;
  readonly message?: Record<string, unknown> | null;
}

interface StatusUpdate {
  readonly key: { readonly id?: string | null };
  readonly update: { readonly status?: number | null };
}

/** A message the server has taken (status 2, "server ack") or that the account has, is proof that it is there. */
const SERVER_ACK = 2;
/** The longest pause between two tries to connect again. */
const MOST_PAUSE_MS = 60_000;
const FIRST_PAUSE_MS = 1_000;
/** How long `connect` waits for the connection to open, unless the test gives another. */
const OPEN_WAIT_MS = 60_000;
/** The most confirmations that are kept; the oldest go first. */
const MOST_CONFIRMED = 5_000;

/** A logger that writes nothing: the library's own lines can hold the text of a message and the keys of the session. */
export const SILENT: Record<string, unknown> = {
  level: "silent",
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};
SILENT.child = () => SILENT;

export interface LibrarySocketOptions {
  /** The session folder: `$APP_HOME/gateways/whatsapp/session`, and no other place. */
  readonly folder: string;
  /** Receives one line per event, in words that hold no text of a message, no number and no key. */
  readonly note: (line: string) => void;
  /** How long `connect` waits for the open connection. */
  readonly openWaitMs?: number;
}

/** The session must be `gateways/whatsapp/session` under the home of the program, and nowhere else. */
/**
 * The connection of the gateway process, kept in a file of the plugin next to the confirmations. The status command reads it, and believes
 * `connected` only while the process that wrote it is alive. The file holds no number and no text.
 */
export function connectionKeptAt(file: string): boolean {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { connected?: unknown; pid?: unknown };
    if (kept.connected !== true || typeof kept.pid !== "number") return false;
    process.kill(kept.pid, 0);
    return true;
  } catch {
    // intentionally ignored: a file that is missing, broken or of a process that has ended says that nothing is connected.
    return false;
  }
}

/**
 * The number of the paired account, from the session's own credentials (their `me` id), or null when no device is paired there. Nothing
 * else of the credentials is read.
 */
export function pairedNumberAt(folder: string): string | null {
  try {
    const creds = JSON.parse(readFileSync(join(folder, "creds.json"), "utf8")) as {
      registered?: unknown;
      me?: { id?: unknown };
    };
    if (creds.registered !== true || typeof creds.me?.id !== "string") return null;
    const digits = creds.me.id.split(":")[0]?.split("@")[0] ?? "";
    return /^\d+$/.test(digits) ? digits : null;
  } catch {
    // intentionally ignored: no credentials, or unreadable ones, give no paired number.
    return null;
  }
}

/** True when the session folder holds credentials that say the device is paired. Nothing else is read. */
export function pairedSessionAt(folder: string): boolean {
  try {
    const creds = JSON.parse(readFileSync(join(folder, "creds.json"), "utf8")) as {
      registered?: unknown;
    };
    return creds.registered === true;
  } catch {
    // intentionally ignored: no credentials, or unreadable ones, are not a paired session.
    return false;
  }
}

function keepConnection(file: string, connected: boolean): void {
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ connected, pid: process.pid }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch {
    // intentionally ignored: a folder that is not there (a close before any start) has no connection to keep; status then reads "not connected".
  }
}

export function checkSessionFolder(folder: string): void {
  const inside =
    basename(dirname(dirname(folder))) === "gateways" && basename(dirname(folder)) === "whatsapp";
  if (basename(folder) !== "session" || !inside)
    throw new GatewayError(
      "ERR_SESSION_PLACE",
      "the WhatsApp session must be in gateways/whatsapp/session under the program's home",
    );
}

/** The session files must belong to this user and have no rights for the group or the others: a file that does not is named, and not used. */
function checkSessionRights(folder: string): void {
  for (const name of readdirSync(folder)) {
    const meta = statSync(join(folder, name));
    if ((meta.mode & 0o077) !== 0)
      throw new GatewayError(
        "ERR_SESSION_RIGHTS",
        `the session file ${name} can be read by others; set its rights to 0600, or pair again at the terminal`,
      );
  }
}

/** Mode 0700 for the folder and 0600 for each file. A file that the library made is set to these, and the rest is left as it is. */
export function setSessionRights(folder: string): void {
  chmodSync(folder, 0o700);
  for (const name of readdirSync(folder)) chmodSync(join(folder, name), 0o600);
}

/** The confirmations of our messages, in a small file of the plugin folder, so that a restart knows them. */
class Confirmed {
  readonly #file: string;
  readonly #ids: string[];

  constructor(file: string, note: (line: string) => void) {
    this.#file = file;
    this.#ids = [];
    if (!existsSync(file)) return;
    try {
      const value: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(value))
        this.#ids.push(...value.filter((one): one is string => typeof one === "string"));
    } catch {
      // intentionally ignored: a confirmations file that is broken says nothing; the outbox then asks the account again, and it is not a reason to stop.
      note("whatsapp: the confirmations file could not be read and is started again");
    }
  }

  has(id: string): boolean {
    return this.#ids.includes(id);
  }

  add(id: string): void {
    if (this.has(id)) return;
    this.#ids.push(id);
    if (this.#ids.length > MOST_CONFIRMED) this.#ids.splice(0, this.#ids.length - MOST_CONFIRMED);
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.#ids), { mode: 0o600 });
    renameSync(temporary, this.#file);
  }
}

/** The fields of a message that `RawMessage` names, and nothing else (plan §13, R19). */
function pickContent(content: Record<string, unknown> | null | undefined): RawContent | undefined {
  if (content === null || content === undefined) return undefined;
  const picked: { -readonly [K in keyof RawContent]?: RawContent[K] } = {};
  if (typeof content.conversation === "string") picked.conversation = content.conversation;
  const extended = content.extendedTextMessage as
    | { text?: unknown; contextInfo?: unknown }
    | undefined;
  if (extended && typeof extended.text === "string") {
    const context = contextOf(extended.contextInfo);
    picked.extendedTextMessage = {
      text: extended.text,
      ...(context === undefined ? {} : { contextInfo: context }),
    };
  }
  const audio = content.audioMessage as { ptt?: unknown; contextInfo?: unknown } | undefined;
  if (audio) {
    const context = contextOf(audio.contextInfo);
    picked.audioMessage = {
      ptt: audio.ptt === true,
      ...(context === undefined ? {} : { contextInfo: context }),
    };
  }
  const protocol = content.protocolMessage as
    | { type?: unknown; key?: { id?: unknown } }
    | undefined;
  if (protocol && typeof protocol.type === "string" && typeof protocol.key?.id === "string")
    picked.protocolMessage = { type: protocol.type, key: { id: protocol.key.id } };
  return picked;
}

/** The context of a message: whether it is forwarded, what it answers, and whom it mentions. Undefined when there is none. */
function contextOf(value: unknown): RawContext | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as { isForwarded?: unknown; stanzaId?: unknown; mentionedJid?: unknown };
  const out: { isForwarded?: boolean; stanzaId?: string; mentionedJid?: readonly string[] } = {};
  if (typeof raw.isForwarded === "boolean") out.isForwarded = raw.isForwarded;
  if (typeof raw.stanzaId === "string") out.stanzaId = raw.stanzaId;
  if (Array.isArray(raw.mentionedJid))
    out.mentionedJid = raw.mentionedJid.filter((one): one is string => typeof one === "string");
  return out;
}

/** One library message as the plugin's shape, or undefined when it has no id or no chat. */
function rawOf(message: LibraryMessage): RawMessage | undefined {
  const { remoteJid, id, fromMe, participant } = message.key;
  if (typeof remoteJid !== "string" || typeof id !== "string") return undefined;
  const stamp = message.messageTimestamp;
  const seconds =
    typeof stamp === "number"
      ? stamp
      : typeof stamp === "object" && stamp !== null
        ? stamp.toNumber()
        : 0;
  const key: RawMessage["key"] =
    participant === null || participant === undefined
      ? { remoteJid, id, fromMe: fromMe === true }
      : { remoteJid, id, fromMe: fromMe === true, participant };
  const content = pickContent(message.message);
  return content === undefined
    ? { key, messageTimestamp: seconds }
    : { key, messageTimestamp: seconds, message: content };
}

/**
 * The socket of the plugin over the library. `connect` waits for the open connection with a limit. A connection that closes is opened again with
 * pauses that grow from 1 s to 60 s, but not when the account was logged out or replaced: then one line, the socket stays closed, and the session
 * is not deleted.
 */
export function librarySocket(
  library: LibraryModule,
  options: LibrarySocketOptions,
): WhatsAppSocket {
  checkSessionFolder(options.folder);
  const { folder, note } = options;
  const confirmed = new Confirmed(join(dirname(folder), "confirmed.json"), note);
  let handler: ((raw: RawMessage) => void) | undefined;
  let current: LibrarySocket | undefined;
  let isOpen = false;
  let stopped = false;
  let pause = FIRST_PAUSE_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let whenOpen: { resolve: () => void; reject: (error: Error) => void } | undefined;

  const confirm = (id: string): void => {
    if (id.startsWith(OWN_ID_PREFIX)) confirmed.add(id);
  };

  const connectionFile = join(dirname(folder), "connection.json");
  const onUpdate = (update: ConnectionUpdate): void => {
    if (update.connection === "open") {
      isOpen = true;
      keepConnection(connectionFile, true);
      pause = FIRST_PAUSE_MS;
      note("whatsapp: connected");
      whenOpen?.resolve();
      whenOpen = undefined;
      return;
    }
    if (update.connection !== "close") return;
    isOpen = false;
    keepConnection(connectionFile, false);
    const code = update.lastDisconnect?.error?.output?.statusCode;
    if (
      code === library.DisconnectReason.loggedOut ||
      code === library.DisconnectReason.connectionReplaced
    ) {
      stopped = true;
      const why =
        code === library.DisconnectReason.loggedOut ? "logged out" : "replaced by another device";
      note(`whatsapp: ${why}; the session is kept; pair again at the terminal`);
      whenOpen?.reject(new GatewayError("ERR_LOGGED_OUT", `the account is ${why}`));
      whenOpen = undefined;
      return;
    }
    note("whatsapp: the connection closed; it is opened again after a pause");
    if (stopped) return;
    retry = setTimeout(() => {
      retry = undefined;
      start().catch((error: unknown) =>
        note(`whatsapp: opening again failed: ${errorCode(error)}`),
      );
    }, pause);
    pause = Math.min(pause * 2, MOST_PAUSE_MS);
  };

  const onUpsert = (upsert: UpsertEvent): void => {
    for (const message of upsert.messages) {
      if (message.key.fromMe === true && typeof message.key.id === "string")
        confirm(message.key.id);
      // Both types are taken: `append` is what waited on the server while nobody was connected, and the echo of our own parts, which are known
      // by their IDs. Old history comes with an event of its own (`messaging-history.set`), and nobody listens to that one.
      const raw = rawOf(message);
      if (raw !== undefined) handler?.(raw);
    }
  };

  const onStatus = (updates: readonly StatusUpdate[]): void => {
    for (const { key, update } of updates) {
      if (typeof key.id === "string" && (update.status ?? 0) >= SERVER_ACK) confirm(key.id);
    }
  };

  const start = async (): Promise<void> => {
    if (stopped) return;
    let auth: LibraryAuth;
    // No session file: the library would start a new device with it. That is pairing, and it is never done here.
    if (!existsSync(join(folder, "creds.json")))
      throw new GatewayError(
        "ERR_NO_SESSION",
        "there is no WhatsApp session yet: run `gateway whatsapp setup` at the terminal to pair it",
      );
    try {
      checkSessionRights(folder);
      auth = await library.useMultiFileAuthState(folder);
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(
        "ERR_SESSION_BROKEN",
        "the session file could not be read; pair again at the terminal",
      );
    }
    if (!auth.state.creds.registered)
      throw new GatewayError(
        "ERR_NO_SESSION",
        "the WhatsApp session is not paired; run `gateway whatsapp setup` at the terminal",
      );
    setSessionRights(folder);
    const socket = library.default({
      auth: auth.state,
      logger: SILENT,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    current = socket;
    socket.ev.on("creds.update", () => {
      void auth.saveCreds().then(() => setSessionRights(folder));
    });
    socket.ev.on("connection.update", (value: ConnectionUpdate) => onUpdate(value));
    socket.ev.on("messages.upsert", (value: UpsertEvent) => onUpsert(value));
    socket.ev.on("messages.update", (value: readonly StatusUpdate[]) => onStatus(value));
  };

  return {
    async connect(): Promise<void> {
      stopped = false;
      await start();
      if (isOpen) return;
      await new Promise<void>((resolve, reject) => {
        const limit = setTimeout(() => {
          whenOpen = undefined;
          reject(
            new GatewayError(
              "ERR_CONNECT_TIMEOUT",
              "the account did not open the connection in time",
            ),
          );
        }, options.openWaitMs ?? OPEN_WAIT_MS);
        whenOpen = {
          resolve: () => {
            clearTimeout(limit);
            resolve();
          },
          reject: (error) => {
            clearTimeout(limit);
            reject(error);
          },
        };
      });
    },

    async close(): Promise<void> {
      stopped = true;
      if (retry !== undefined) clearTimeout(retry);
      retry = undefined;
      isOpen = false;
      keepConnection(connectionFile, false);
      current?.end(undefined);
      current = undefined;
    },

    async sendMessage(jid, content, sent): Promise<void> {
      if (!isOpen || current === undefined)
        throw new GatewayError("ERR_CHANNEL_DOWN", "the account is not connected");
      await current.sendMessage(jid, content, { messageId: sent.messageId });
    },

    onRawMessage(next: (raw: RawMessage) => void): void {
      handler = next;
    },

    async find(messageId: string): Promise<LookupResult> {
      return confirmed.has(messageId) ? "present" : "unknown";
    },
  };
}

function errorCode(error: unknown): string {
  return error instanceof GatewayError ? error.code : "ERR_UNKNOWN";
}
