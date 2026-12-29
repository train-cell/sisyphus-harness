/**
 * The mock transport (plan §13: "every test, evaluation, demo and evolution run uses it"). It talks to a channel that runs on this
 * machine, over HTTP on loopback only. Any other address is refused when the transport is made, so nothing leaves the machine
 * by configuration. A silent or broken answer is `uncertain`: the message may have arrived, and nobody decides that on a guess.
 */
import { GatewayError } from "./errors.ts";
import {
  type ChannelTraits,
  type ChannelTransport,
  type DeliveryResult,
  type InboundMessage,
  type LookupResult,
  type OutboundMessage,
  partKey,
} from "./types.ts";

export interface MockTransportOptions {
  /** The address of the channel on this machine, for example `http://127.0.0.1:4100`. */
  readonly url: string;
  /** Longest wait for one answer. A later answer is not waited for: the caller then looks first. */
  readonly timeoutMs: number;
  /** How often inbound messages are asked for. */
  readonly pollMs: number;
  /** What the channel on the other side says of itself. */
  readonly traits?: Partial<ChannelTraits>;
}

/** True for the loopback names only. A name is never looked up, so no resolver can send us elsewhere. */
export function isLoopbackUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // intentionally ignored: a text that is no address is refused by the caller with its own message
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  return ["127.0.0.1", "[::1]"].includes(parsed.hostname);
}

export class MockTransport implements ChannelTransport {
  readonly #base: string;
  readonly #timeoutMs: number;
  readonly #pollMs: number;
  readonly traits: ChannelTraits;
  readonly #handlers: Array<(message: InboundMessage) => unknown> = [];
  #polling: ReturnType<typeof setTimeout> | null = null;
  #cursor = 0;
  #closed = false;

  constructor(options: MockTransportOptions) {
    if (!isLoopbackUrl(options.url))
      throw new GatewayError(
        "ERR_MOCK_EXTERNAL",
        "the mock transport talks to loopback only, and this address is not one",
      );
    this.#base = options.url.replace(/\/$/, "");
    this.#timeoutMs = options.timeoutMs;
    this.#pollMs = options.pollMs;
    // A program on this computer that has not finished in twice the time of an answer has failed.
    const settle_ms = options.timeoutMs * 2;
    this.traits = { counts: "graphemes", most: 4_000, settle_ms, ...options.traits };
  }

  async connect(): Promise<void> {
    this.#closed = false;
    this.#schedulePoll(0);
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#polling !== null) clearTimeout(this.#polling);
    this.#polling = null;
  }

  onMessage(handler: (message: InboundMessage) => unknown): void {
    this.#handlers.push(handler);
  }

  async send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
    const key = partKey(message, index);
    const text = message.parts[index] ?? "";
    try {
      const response = await fetch(`${this.#base}/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, channel: message.channel, chat_id: message.chat_id, text }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) return "uncertain";
      const body = (await response.json()) as { result?: unknown };
      if (body.result === "delivered" || body.result === "refused") return body.result;
      return "uncertain";
    } catch {
      // intentionally ignored: a lost connection or a timeout says nothing about the message itself. It is uncertain.
      return "uncertain";
    }
  }

  /**
   * A sound of the answer, sent beside its text part: the bytes go to the channel by their own key, not through the outbox, so that they are
   * never kept in the ledger. `uncertain` when no clear answer comes, as for a text part.
   */
  async sendSound(
    channel: string,
    chatId: string,
    key: string,
    audio: Uint8Array,
    mimetype: string,
  ): Promise<DeliveryResult> {
    const audio_base64 = Buffer.from(audio).toString("base64");
    return this.#sendBytes("/sound", { key, channel, chat_id: chatId, mimetype, audio_base64 });
  }

  /** A picture with the words below it. Its bytes are never kept in the ledger, as those of a sound. */
  async sendPicture(
    channel: string,
    chatId: string,
    key: string,
    { bytes, mimetype }: { readonly bytes: Uint8Array; readonly mimetype: string },
    caption: string,
  ): Promise<DeliveryResult> {
    const image_base64 = Buffer.from(bytes).toString("base64");
    const at = { key, channel, chat_id: chatId };
    return this.#sendBytes("/picture", { ...at, mimetype, caption, image_base64 });
  }

  async #sendBytes(path: string, body: object): Promise<DeliveryResult> {
    try {
      const response = await fetch(`${this.#base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) return "uncertain";
      const said = (await response.json()) as { result?: unknown };
      if (said.result === "delivered" || said.result === "refused") return said.result;
      return "uncertain";
    } catch {
      // intentionally ignored: a lost connection or a timeout says nothing about what was sent. It is uncertain.
      return "uncertain";
    }
  }

  /** Throws ERR_CHANNEL_DOWN when no answer comes. Then nothing is known, and nothing may be sent. */
  async lookup(key: string): Promise<LookupResult> {
    try {
      const response = await fetch(`${this.#base}/lookup?key=${encodeURIComponent(key)}`, {
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const body = (await response.json()) as { state?: unknown };
      if (body.state === "present" || body.state === "absent" || body.state === "unknown")
        return body.state;
    } catch {
      // intentionally ignored: the reason is not shown. A lookup that gives no answer is the channel being down.
    }
    throw new GatewayError("ERR_CHANNEL_DOWN", "the channel gave no usable answer to the lookup");
  }

  #schedulePoll(delayMs: number): void {
    if (this.#closed) return;
    this.#polling = setTimeout(() => void this.#poll(), delayMs);
  }

  async #poll(): Promise<void> {
    let items: Array<{ seq: number; message: InboundMessage }>;
    try {
      const response = await fetch(`${this.#base}/inbound?after=${this.#cursor}`, {
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      items = ((await response.json()) as { messages: typeof items }).messages;
    } catch {
      // intentionally ignored: the channel is down for now. The poll goes on after a pause, which is the reconnect.
      this.#schedulePoll(this.#pollMs);
      return;
    }
    // In the order of the channel, so that the place up to which everything is taken has no gap behind it.
    for (const item of items.toSorted((a, b) => a.seq - b.seq)) {
      try {
        for (const handler of this.#handlers) await handler(item.message);
      } catch {
        // intentionally ignored: the handler says itself what is wrong. The message was not taken, so the next poll brings it again.
        break;
      }
      this.#cursor = item.seq;
    }
    this.#schedulePoll(this.#pollMs);
  }
}
