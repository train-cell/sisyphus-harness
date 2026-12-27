/** The owner's own chat on the played channel: what the owner types there, and what comes back. */
import { expect } from "vitest";
import { messageKey } from "../../../gateways/src/core/inbound.ts";
import { type InboundMessage, parseInbound } from "../../../gateways/src/core/types.ts";
import { canonicalId } from "../../../gateways/src/whatsapp/identity.ts";
import type { FakeChannel } from "../../../gateways/test/support/fake-channel.ts";

export const OWNER = "15555550100";
export const ASSISTANT = "15555550199";
export const OWNER_ID = `${OWNER}@s.whatsapp.net`;
const WAIT = { timeout: 60_000 };

export class OwnerChat {
  readonly channel: FakeChannel;
  #seq = 0;

  constructor(channel: FakeChannel) {
    this.channel = channel;
  }

  /** What the `gateway` program needs to work for this chat. */
  get place(): Record<string, string> {
    return {
      ...{ APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: this.channel.url },
      ...{ APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT },
    };
  }

  /** The time of a message: the one of this computer, for a channel in a process of its own. */
  protected now(): Date {
    return new Date();
  }

  /** What the owner types in the owner's own chat now. */
  message(words: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    this.#seq += 1;
    return {
      ...{ channel: "whatsapp", account: ASSISTANT, message_id: `WA-${this.#seq}` },
      ...{ sender_id: OWNER_ID, chat_id: OWNER_ID, chat_kind: "private", kind: "text" },
      ...{ text: words, received_at: this.now().toISOString() },
      ...over,
    };
  }

  /** A message as the channel reads it. */
  read(message: Record<string, unknown>): InboundMessage {
    const read = parseInbound(message);
    return { ...read, chat_id: canonicalId(read.chat_id) ?? read.chat_id };
  }

  /** Every reply to this message that has come to its chat, in order. The key of a reply has the name of its message in it. */
  repliesTo(message: Record<string, unknown>): string[] {
    const name = messageKey(this.read(message));
    return this.channel
      .arrived()
      .filter(({ key }) => key.includes(name))
      .map(({ text: said }) => said);
  }

  /** Writes a message, sends it and waits for the reply to it. */
  asks(words: string, over: Record<string, unknown> = {}): Promise<string> {
    return this.sends(this.message(words, over));
  }

  /** Sends a message that was written before, and waits for the reply to it. */
  async sends(message: Record<string, unknown>): Promise<string> {
    this.channel.push(message);
    await expect.poll(() => this.repliesTo(message).length, WAIT).toBeGreaterThan(0);
    return this.repliesTo(message).at(-1) ?? "";
  }
}
