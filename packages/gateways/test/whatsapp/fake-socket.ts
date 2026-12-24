/**
 * The stand-in for the WhatsApp library in the tests of the socket. The library is not installed here, so it stands in: it records what is sent
 * and hands on what a test receives (stands in: the WhatsApp library, pending-live).
 */
import type { OutgoingContent } from "../../src/whatsapp/outgoing.ts";
import type { RawMessage, WhatsAppSocket } from "../../src/whatsapp/socket.ts";

export class FakeSocket implements WhatsAppSocket {
  readonly sent: Array<{ jid: string; content: OutgoingContent; messageId: string }> = [];
  refuseNext = false;
  #handler: ((raw: RawMessage) => void) | null = null;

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
  ): Promise<void> {
    if (this.refuseNext) {
      this.refuseNext = false;
      throw new Error("the library refused the send");
    }
    this.sent.push({ jid, content, messageId: options.messageId });
  }

  receive(raw: RawMessage): void {
    if (this.#handler === null) throw new Error("no handler is set");
    this.#handler(raw);
  }
}
