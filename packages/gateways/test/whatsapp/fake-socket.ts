/**
 * The stand-in for the WhatsApp library in the tests of the socket and of the day. The library is not installed here, so it stands in: it
 * records what is sent, keeps the IDs of what was sent in a file when it is given one (so that another process, after a kill, finds the same
 * account), and hands on what a test receives (stands in: the WhatsApp library, pending-live).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { DeliveryResult, LookupResult } from "../../src/core/types.ts";
import type { OutgoingContent } from "../../src/whatsapp/outgoing.ts";
import type { RawMessage, WhatsAppSocket } from "../../src/whatsapp/socket.ts";

export interface FakeSocketOptions {
  /** A file that keeps the IDs of the messages that the account has, so that another process sees them. */
  readonly file?: string;
}

// stands in: the WhatsApp library, which is not installed here and is pending-live
export class FakeSocket implements WhatsAppSocket {
  readonly sent: Array<{ jid: string; content: OutgoingContent; messageId: string }> = [];
  refuseNext = false;
  /** Every ID that the channel asked the account about, in order: a test waits for the passes of the worker through it. */
  readonly looked: string[] = [];
  /** Every ID that the channel tried to send, the ones that threw too: a test counts the attempts, not only what arrived. */
  readonly attempts: string[] = [];
  /** When true, the account cannot be reached: a send throws, and the account cannot say what it has. */
  down = false;
  readonly #file: string | undefined;
  #handler: ((raw: RawMessage) => void) | null = null;

  constructor(options: FakeSocketOptions = {}) {
    this.#file = options.file;
  }

  onRawMessage(handler: (raw: RawMessage) => void): void {
    this.#handler = handler;
  }

  async connect(): Promise<void> {
    // nothing is opened: the library is not here
  }

  async close(): Promise<void> {
    // nothing is closed: the library is not here
  }

  async sendMessage(
    jid: string,
    content: OutgoingContent,
    options: { readonly messageId: string },
  ): Promise<DeliveryResult> {
    this.attempts.push(options.messageId);
    if (this.refuseNext) {
      this.refuseNext = false;
      throw new Error("the library refused the send");
    }
    if (this.down) throw new Error("the account cannot be reached");
    this.sent.push({ jid, content, messageId: options.messageId });
    if (this.#file !== undefined)
      appendFileSync(this.#file, `${JSON.stringify({ id: options.messageId })}\n`);
    return "delivered";
  }

  /** No test of this stand-in sends a voice note: the ones that do use the played library. */
  async loadNote(): Promise<Uint8Array> {
    throw new Error("this account has no sounds");
  }

  async find(messageId: string): Promise<LookupResult> {
    this.looked.push(messageId);
    if (this.down) return "unknown";
    if (this.sent.some((entry) => entry.messageId === messageId) || this.#stored(messageId))
      return "present";
    return "absent";
  }

  #stored(messageId: string): boolean {
    if (this.#file === undefined || !existsSync(this.#file)) return false;
    return readFileSync(this.#file, "utf8")
      .split("\n")
      .some((line) => line !== "" && (JSON.parse(line) as { id: string }).id === messageId);
  }

  receive(raw: RawMessage): void {
    if (this.#handler === null) throw new Error("no handler is set");
    this.#handler(raw);
  }
}
