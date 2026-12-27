/**
 * The WhatsApp socket of the plugin, made from the library (plan §13, R56). The library is a parameter: the program gives the real module only
 * when the switch is on and the owner has it installed, and a test gives a module of its own. The shapes below are Baileys 7.3.0, read in
 * `docs/guides/WHATSAPP.md` (the file and line of each one are there). Nothing here pairs a device: a missing session is a sentence, not a pairing.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Clock, SystemClock } from "@harness/cron";
import { OWN_ID_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import type { DeliveryResult, LookupResult } from "../core/types.ts";
import { isObject, readKept, writeKept } from "./kept.ts";
import { bytesOf, NoteBook } from "./notes.ts";
import type { OutgoingContent } from "./outgoing.ts";
import type { RawContent, RawContext, RawMessage, WhatsAppSocket } from "./socket.ts";

/** `makeWASocket` and its helpers, as the library exports them (lib/Socket/index.d.ts:2, lib/Utils/use-multi-file-auth-state.d.ts:39). */
export interface LibraryModule {
  readonly default: (config: LibraryConfig) => LibrarySocket;
  readonly useMultiFileAuthState: (folder: string) => Promise<LibraryAuth>;
  /** lib/Utils/messages.d.ts:87. The address in the message has to be one of WhatsApp's own: the library refuses any other. */
  readonly downloadMediaMessage: (
    message: LibraryMessage,
    type: "stream",
    options: { readonly options: { readonly signal: AbortSignal } },
  ) => Promise<AsyncIterable<Uint8Array> & { destroy(error?: Error): unknown }>;
  /** lib/Types/index.d.ts:39. Only the two codes that the plugin reads. */
  readonly DisconnectReason: { readonly loggedOut: number; readonly connectionReplaced: number };
}

export interface Credentials {
  readonly me?: { readonly id?: unknown } | undefined;
  readonly account?: unknown;
}

/**
 * The credentials of a paired device have the account that the server gave it (lib/Utils/validate-connection.js:189). `registered` does not
 * say it: the library sets that one for a phone number only, and there already before the server has answered (lib/Socket/messages-recv.js:1607).
 */
export const isPaired = (creds: Credentials | null): boolean =>
  typeof creds?.account === "object" && creds.account !== null;

export interface LibraryAuth {
  /** `creds.account` is there once a device is paired. `creds.registered` says something else (see `isPaired`). */
  readonly state: { readonly creds: Credentials; readonly keys?: unknown };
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
  /** The frames of the server, by the names that the library itself listens to (lib/Socket/socket.d.ts:15, lib/Socket/socket.js:670). */
  readonly ws: { on(event: string, handler: (frame: never) => void): void };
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

export interface ConnectionUpdate {
  readonly connection?: "open" | "close" | "connecting";
  /** The text of the code for the phone's camera (lib/Types/State.d.ts). */
  readonly qr?: string | undefined;
  /** The server has given this device its account (lib/Socket/socket.js:1257). */
  readonly isNewLogin?: boolean;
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

export interface LibraryMessage {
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

/**
 * The word of the server about one message of ours: it has it, or `error` says that it refuses it. The library has this frame for itself and
 * gives an event only for the refusal (lib/Socket/messages-recv.js:2428, :2610), so the plugin listens to the frame.
 */
interface ServerAck {
  readonly attrs: { readonly id?: string; readonly error?: string };
}
const SERVER_ACK_FRAME = "CB:ack,class:message";
/** The lowest status that proves that a message is there (2, "server ack"): the phone's own receipt gives a higher one. */
const SERVER_ACK = 2;
/** So long a send waits for the word of the server. After it nobody knows, and the message is not counted as sent. */
const ACK_WAIT_MS = 10_000;
/** So long the sound of a voice note may take to come. */
const SOUND_WAIT_MS = 60_000;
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
  /** How long a send waits for the word of the server. */
  readonly ackWaitMs?: number;
  /**
   * Whose voice notes are kept, so that their sound can be loaded. Without it nobody's are: anybody can write to the account, and what a
   * stranger sends must not fill the file, push out a note of the owner or take its place under the same ID.
   */
  readonly keepsNoteOf?: (raw: RawMessage) => boolean;
  readonly clock?: Pick<Clock, "now">;
}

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
 * The credentials that the library would use: `creds.json`, or `creds.json.bak` when the first is not there. The library puts the old file
 * beside before it puts the new one in its place, so a stop between the two leaves only that one (lib/Utils/use-multi-file-auth-state.js:117).
 */
function credentialsAt(folder: string): Credentials | null {
  const file = ["creds.json", "creds.json.bak"].find((name) => existsSync(join(folder, name)));
  if (file === undefined) return null;
  try {
    return JSON.parse(readFileSync(join(folder, file), "utf8")) as Credentials;
  } catch {
    // intentionally ignored: credentials that cannot be read pair nothing. The start of the channel tells the owner so.
    return null;
  }
}

/** The number of the paired account, from its own credentials, or null when no device is paired. Nothing else of them is read. */
export function pairedNumberAt(folder: string): string | null {
  const creds = credentialsAt(folder);
  if (!isPaired(creds) || typeof creds?.me?.id !== "string") return null;
  const digits = creds.me.id.split(":")[0]?.split("@")[0] ?? "";
  return /^\d+$/.test(digits) ? digits : null;
}

/** True when the session folder holds credentials that say the device is paired. Nothing else is read. */
export const pairedSessionAt = (folder: string): boolean => isPaired(credentialsAt(folder));

/** True when credentials are there that must not be written over: a paired device, or a file that cannot be read and may be one. */
export const hasSessionAt = (folder: string): boolean => {
  const creds = credentialsAt(folder);
  return creds === null ? existsSync(join(folder, "creds.json")) : isPaired(creds);
};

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

/** The session must be `gateways/whatsapp/session` under the home of the program, and nowhere else. */
export function checkSessionFolder(folder: string): void {
  const inside =
    basename(dirname(dirname(folder))) === "gateways" && basename(dirname(folder)) === "whatsapp";
  if (basename(folder) !== "session" || !inside)
    throw new GatewayError(
      "ERR_SESSION_PLACE",
      "the WhatsApp session must be in gateways/whatsapp/session under the program's home",
    );
}

/**
 * A session in a folder that others can open may be known to them, so it is not used: that is for the owner to decide. The rights of the files
 * in a closed folder say nothing: the library writes them with ordinary ones, all the time.
 */
function checkSessionRights(folder: string): void {
  const meta = lstatSync(folder);
  if (meta.isDirectory() && meta.uid === process.getuid?.() && (meta.mode & 0o077) === 0) return;
  throw new GatewayError(
    "ERR_SESSION_RIGHTS",
    `the session folder ${basename(folder)} can be opened by others, or is not your own; set its rights to 0700, or pair again at the terminal`,
  );
}

/** Mode 0700 for the folder and 0600 for each file in it, whatever the library gave them. */
export function setSessionRights(folder: string): void {
  chmodSync(folder, 0o700);
  for (const name of readdirSync(folder)) {
    try {
      chmodSync(join(folder, name), 0o600);
    } catch (error) {
      // intentionally ignored: the library has put the file in the place of another one since the folder was read.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

const idsOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined;

/** The confirmations of our messages, in a small file of the plugin folder, so that a restart knows them. */
class Confirmed {
  readonly #file: string;
  #ids: readonly string[];

  constructor(file: string, note: (line: string) => void) {
    this.#file = file;
    const { value, damaged } = readKept(file, idsOf);
    this.#ids = value ?? [];
    // Without it the owner is asked about a message that was on its way, and nothing is sent twice: it is no reason to stop.
    if (damaged !== undefined)
      note("whatsapp: the confirmations file could not be read and is started again");
  }

  has(id: string): boolean {
    return this.#ids.includes(id);
  }

  add(id: string): void {
    if (this.has(id)) return;
    this.#ids = [...this.#ids, id].slice(-MOST_CONFIRMED);
    writeKept(this.#file, this.#ids);
  }
}

/** What only wraps a content: a chat with disappearing messages, a view once, a file with words (lib/Utils/messages.js:872). */
const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "documentWithCaptionMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "associatedChildMessage",
  "groupStatusMessage",
  "groupStatusMessageV2",
  "audioStickerMessage",
];
/** The wrapper of a message that was changed. The library looks through it like through the others, and then the new words look fresh. */
const EDIT_WRAPPER = "editedMessage";
/** The library looks through so many of them. */
const MOST_WRAPPERS = 5;
/** What refers to another message or serves the phone, and is nothing that a person says (lib/Utils/group-status.js:14). */
const SIGNALS = new Set([
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "pollUpdateMessage",
  "encEventResponseMessage",
  "secretEncryptedMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "senderKeyDistributionMessage",
  "fastRatchetKeySenderKeyDistributionMessage",
  "messageContextInfo",
  "messageHistoryNotice",
  "statusNotificationMessage",
]);
/** `SecretEncType.MESSAGE_EDIT` (lib/Utils/message-addon.js:9). */
const SECRET_EDIT = 2;

function unwrapped(content: Record<string, unknown>): Record<string, unknown> {
  let inner = content;
  for (let depth = 0; depth < MOST_WRAPPERS; depth += 1) {
    const wrapper = WRAPPERS.map((name) => inner[name]).find(isObject);
    if (wrapper === undefined || !isObject(wrapper.message)) break;
    inner = wrapper.message;
  }
  return inner;
}

/** The fields of a message that `RawMessage` names, and nothing else (plan §13, R19). */
function pickContent(message: Record<string, unknown> | null | undefined): RawContent | undefined {
  if (message === null || message === undefined) return undefined;
  const content = unwrapped(message);
  if (isObject(content[EDIT_WRAPPER])) return { isEdit: true };
  const { protocolMessage: protocol, secretEncryptedMessage: secret } = content;
  // The kind of an edit is a number there, and the new words come with it. The server may also give them sealed.
  if (isObject(protocol) && isObject(protocol.editedMessage)) return { isEdit: true };
  if (isObject(secret) && secret.secretEncType === SECRET_EDIT) return { isEdit: true };
  if (typeof content.conversation === "string" && content.conversation !== "")
    return { conversation: content.conversation };
  const { extendedTextMessage: extended, audioMessage: audio } = content;
  if (isObject(extended) && typeof extended.text === "string") {
    const contextInfo = contextOf(extended.contextInfo);
    return {
      extendedTextMessage: {
        text: extended.text,
        ...(contextInfo === undefined ? {} : { contextInfo }),
      },
    };
  }
  if (isObject(audio)) {
    const contextInfo = contextOf(audio.contextInfo);
    return {
      audioMessage: {
        ptt: audio.ptt === true,
        ...(contextInfo === undefined ? {} : { contextInfo }),
      },
    };
  }
  const isOther = Object.entries(content).some(
    ([name, value]) => isObject(value) && !SIGNALS.has(name),
  );
  return { isOther };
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
  const notes = new NoteBook(
    join(dirname(folder), "notes.json"),
    options.clock ?? new SystemClock(),
  );
  let handler: ((raw: RawMessage) => void) | undefined;
  let current: LibrarySocket | undefined;
  let isOpen = false;
  let stopped = false;
  let pause = FIRST_PAUSE_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let whenOpen: { resolve: () => void; reject: (error: Error) => void } | undefined;
  /** Why the last try to open again failed: each reason is told once. */
  let told: string | undefined;
  /** The sends that wait for the word of the server. */
  const waiting = new Map<string, (result: DeliveryResult) => void>();

  const confirm = (id: string): void => {
    if (!id.startsWith(OWN_ID_PREFIX)) return;
    confirmed.add(id);
    waiting.get(id)?.("delivered");
  };

  const refuse = (id: string): void => {
    const answer = waiting.get(id);
    if (answer !== undefined) answer("refused");
    else if (id.startsWith(OWN_ID_PREFIX))
      note("whatsapp: the server has refused a message that nobody waits for any more");
  };

  const openAgain = (): void => {
    if (stopped || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      start().catch((error: unknown) => {
        const code = errorCode(error);
        if (code !== told) note(`whatsapp: opening again failed: ${code}; it is tried again`);
        told = code;
        openAgain();
      });
    }, pause);
    pause = Math.min(pause * 2, MOST_PAUSE_MS);
  };

  const connectionFile = join(dirname(folder), "connection.json");
  const onUpdate = (update: ConnectionUpdate): void => {
    if (update.connection === "open") {
      isOpen = true;
      keepConnection(connectionFile, true);
      pause = FIRST_PAUSE_MS;
      told = undefined;
      note("whatsapp: connected");
      whenOpen?.resolve();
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
      return;
    }
    if (stopped) return;
    note("whatsapp: the connection closed; it is opened again after a pause");
    openAgain();
  };

  const onUpsert = (upsert: UpsertEvent): void => {
    for (const message of upsert.messages) {
      const { id } = message.key;
      if (message.key.fromMe === true && id?.startsWith(OWN_ID_PREFIX)) {
        // As `append` it is the library's copy of what it is sending (lib/Socket/messages-send.js:1882). It comes also when the server refuses
        // the message, so it proves nothing, and nobody may take it for an echo.
        if (upsert.type === "append") continue;
        confirm(id);
      }
      // Both types are taken: `append` is also what waited on the server while nobody was connected. Old history comes with an event of its own
      // (`messaging-history.set`), and nobody listens to that one.
      const raw = rawOf(message);
      if (raw === undefined) continue;
      if (message.message && options.keepsNoteOf?.(raw) === true)
        notes.keep(raw.key.id, unwrapped(message.message).audioMessage);
      handler?.(raw);
    }
  };

  const onStatus = (updates: readonly StatusUpdate[]): void => {
    for (const { key, update } of updates) {
      if (typeof key.id === "string" && (update.status ?? 0) >= SERVER_ACK) confirm(key.id);
    }
  };

  const onAck = ({ attrs }: ServerAck): void => {
    if (attrs.id === undefined) return;
    if (attrs.error === undefined) confirm(attrs.id);
    else refuse(attrs.id);
  };

  const start = async (): Promise<void> => {
    if (stopped) return;
    let auth: LibraryAuth;
    // No session file: the library would start a new device with it. That is pairing, and it is never done here.
    if (credentialsAt(folder) === null && !existsSync(join(folder, "creds.json")))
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
    if (!isPaired(auth.state.creds))
      throw new GatewayError(
        "ERR_NO_SESSION",
        "the WhatsApp session is not paired; run `gateway whatsapp setup` at the terminal",
      );
    setSessionRights(folder);
    // The channel was closed while the session was read.
    if (stopped) return;
    const socket = library.default({
      auth: auth.state,
      logger: SILENT,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    current = socket;
    socket.ev.on("creds.update", () => {
      auth
        .saveCreds()
        .then(() => setSessionRights(folder))
        .catch(() => note("whatsapp: the session could not be written; look at the disk"));
    });
    // A socket that another one has followed says nothing about the connection any more.
    socket.ev.on("connection.update", (value: ConnectionUpdate) => {
      if (current === socket) onUpdate(value);
    });
    socket.ev.on("messages.upsert", (value: UpsertEvent) => onUpsert(value));
    socket.ev.on("messages.update", (value: readonly StatusUpdate[]) => onStatus(value));
    socket.ws.on(SERVER_ACK_FRAME, (frame: ServerAck) => onAck(frame));
  };

  /** Resolves when the connection is open, and rejects when it does not open in time or the account is not ours any more. */
  const opened = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (isOpen) return resolve();
      const limit = setTimeout(
        () =>
          whenOpen?.reject(
            new GatewayError(
              "ERR_CONNECT_TIMEOUT",
              "the account did not open the connection in time",
            ),
          ),
        options.openWaitMs ?? OPEN_WAIT_MS,
      );
      const settled = (): void => {
        clearTimeout(limit);
        whenOpen = undefined;
      };
      whenOpen = {
        resolve: () => {
          settled();
          resolve();
        },
        reject: (error) => {
          settled();
          reject(error);
        },
      };
    });

  const close = (): void => {
    stopped = true;
    clearTimeout(retry);
    retry = undefined;
    isOpen = false;
    keepConnection(connectionFile, false);
    // A session that was refused has made no socket, and nothing of it is touched.
    if (current === undefined) return;
    current.end(undefined);
    current = undefined;
    // The library has written key files with every message, with ordinary rights.
    if (existsSync(folder)) setSessionRights(folder);
  };

  return {
    async connect(): Promise<void> {
      stopped = false;
      try {
        await start();
        await opened();
      } catch (error) {
        // Nobody uses a socket that did not open, so it must not go on trying behind the back of the caller.
        close();
        throw error;
      }
    },

    async close(): Promise<void> {
      close();
    },

    async sendMessage(jid, content, sent): Promise<DeliveryResult> {
      if (!isOpen || current === undefined)
        throw new GatewayError("ERR_CHANNEL_DOWN", "the account is not connected");
      const { messageId } = sent;
      let limit: ReturnType<typeof setTimeout> | undefined;
      const word = new Promise<DeliveryResult>((resolve) => {
        waiting.set(messageId, resolve);
        limit = setTimeout(() => resolve("uncertain"), options.ackWaitMs ?? ACK_WAIT_MS);
      });
      try {
        // The library is done when it has written to the network. Only the word of the server says that the message is there.
        await current.sendMessage(jid, content, { messageId });
        return await word;
      } finally {
        clearTimeout(limit);
        waiting.delete(messageId);
      }
    },

    onRawMessage(next: (raw: RawMessage) => void): void {
      handler = next;
    },

    async loadNote(id: string, most: number): Promise<Uint8Array> {
      const options = { signal: AbortSignal.timeout(SOUND_WAIT_MS) };
      const message = notes.messageOf(id);
      return bytesOf(await library.downloadMediaMessage(message, "stream", { options }), most);
    },

    async find(messageId: string): Promise<LookupResult> {
      if (confirmed.has(messageId)) return "present";
      // Without a connection nothing is begun: a reply that waits for the network is not one of which nobody knows the end.
      if (!isOpen) throw new GatewayError("ERR_CHANNEL_DOWN", "the account is not connected");
      return "unknown";
    },
  };
}

function errorCode(error: unknown): string {
  return error instanceof GatewayError ? error.code : "ERR_UNKNOWN";
}
