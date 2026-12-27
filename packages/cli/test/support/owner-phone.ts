/**
 * The phone of the owner and the changes of the harness (plan §13 function 3, D67): a workshop with a real kernel and real changes in it, the
 * played channel, and what the owner writes and reads there. A test starts the channel in its own process (`starts`), with a clock that it can
 * move, or the whole `gateway` program (`gateway`). The gate's word comes from `Changes.decide`, which says what stands in for it.
 */
import { SimClock } from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { expect, onTestFinished } from "vitest";
import { messageKey } from "../../../gateways/src/core/inbound.ts";
import { type InboundMessage, parseInbound } from "../../../gateways/src/core/types.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../../gateways/src/whatsapp/channel.ts";
import { Decisions } from "../../../gateways/src/whatsapp/decisions.ts";
import { allowApprovals } from "../../../gateways/src/whatsapp/device.ts";
import { canonicalId } from "../../../gateways/src/whatsapp/identity.ts";
import { TRAITS } from "../../../gateways/src/whatsapp/outgoing.ts";
import { type FakeChannel, startFakeChannel } from "../../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { reviewPort } from "../../src/gateway/review.ts";
import { projectId } from "../../src/work/project.ts";
import { Changes, type Place, placeOf, type Texts } from "./changes.ts";
import { startGatewayProcess } from "./gateway-process.ts";
import { Workshop } from "./workshop.ts";

export const OWNER = "15555550100";
export const ASSISTANT = "15555550199";
export const OWNER_ID = `${OWNER}@s.whatsapp.net`;
export const OTHER_ID = "15555550102@s.whatsapp.net";
const WAIT = { timeout: 60_000 };
const START = "2026-12-25T07:00:00Z";
/** The answer of the core to a free text: whoever hears it knows that the words were no command here. */
export const CORE_ANSWER = "core answer";

/** A card of a change, as the owner reads it. */
export interface SeenCard {
  readonly id: string;
  /** The code to say yes with, or undefined when the card sends to the computer. */
  readonly code: string | undefined;
  readonly text: string;
}

export class OwnerPhone {
  readonly shop: Workshop;
  readonly changes: Changes;
  readonly channel: FakeChannel;
  readonly clock = new SimClock(START);
  /** What the channel has noted, for the codes of the kernel that the owner does not see. */
  readonly noted: string[] = [];
  #running: WhatsAppChannel | undefined;
  #seq = 0;
  /** The time of a message. The program in a process of its own has the real clock. */
  #now = (): Date => this.clock.now();

  private constructor(shop: Workshop, changes: Changes, channel: FakeChannel) {
    this.shop = shop;
    this.changes = changes;
    this.channel = channel;
  }

  static async open(): Promise<OwnerPhone> {
    const shop = await Workshop.open({ keepsSecrets: true });
    // The gateway works in a real project folder with one commit.
    await shop.scene([says(text("Γεια σου."))]);
    const channel = await startFakeChannel();
    const phone = new OwnerPhone(shop, await Changes.in(shop), channel);
    await setWhatsApp(shop.at.owner, true);
    onTestFinished(async () => {
      await phone.stops();
      await channel.close();
      await shop.close();
      await closeReplays();
    });
    return phone;
  }

  /** The owner lets the account decide for them, as `gateway whatsapp allow-approvals` does it. Gives the ID of the device. */
  pairs(): Promise<string> {
    const { owner, system, home } = this.shop.at;
    return allowApprovals(owner, system, home);
  }

  /** A change that the owner has to decide: proposed, gated, and put before the owner. */
  async waits(
    id: string,
    artifact: string,
    texts: Texts,
    place: Place = placeOf(artifact),
  ): Promise<void> {
    await this.changes.propose(id, artifact, texts, `case-${id}`, place);
    if (place.ring !== "ring_2a")
      await this.shop.at.system.call("promotion.check_part", { candidate_id: id });
    await this.changes.decide(id, "accept");
    await this.changes.step("promotion.start_shadow", id, projectId(this.shop.root));
  }

  async status(id: string): Promise<string> {
    return (await this.changes.story(id)).status;
  }

  /** The questions that are open in the kernel now. */
  async questions(): Promise<
    readonly { approval: ContractTypes["ApprovalRecord"]; short_code: string }[]
  > {
    return (await this.shop.at.system.call("trust.approval_list", {})).questions;
  }

  /**
   * The channel, in the process of the test, on the clock of this phone. `between` is what happens at the computer right after an answer has looked
   * at its change and before the kernel is asked. `perMinute` is the owner's limit of replies.
   */
  async starts(between?: () => Promise<unknown>, perMinute = 500): Promise<void> {
    const { shop, channel, clock } = this;
    const port = reviewPort(shop.at.system, shop.at.home);
    const present: typeof port.present = async (id) => {
      const facts = await port.present(id);
      await between?.();
      return facts;
    };
    this.#running = await startWhatsapp({
      ...{ kernel: shop.at.system, appHome: shop.at.home, clock, url: channel.url },
      env: { APP_GATEWAY_MODE: "mock" },
      transport: playedTransport(channel.url),
      ...{ account: ASSISTANT, ownerChat: OWNER_ID },
      rules: {
        ...{ allowed_senders: [`+${OWNER}`], groups_enabled: false, allowed_groups: [] },
        ...{ mention: "@assistant", max_replies_per_minute: perMinute },
      },
      // stands in: the core's answer to a free text, which has a run behind it. These tests only see that a text went there.
      answer: async () => CORE_ANSWER,
      projects: async () => [{ project_id: projectId(shop.root), name: "harness" }],
      note: ({ what, code }) => this.noted.push(`${what} ${code}`),
      pauseMs: 20,
      // watches: when an answer has looked at its change. Every look is the real one.
      review: { ...port, present },
    });
  }

  async stops(): Promise<void> {
    await this.#running?.close();
    this.#running = undefined;
  }

  /** The `gateway` program in a process of its own. `program` is another file that starts it, for a test that has to hold it. */
  gateway(
    env: Record<string, string> = {},
    program?: string,
  ): ReturnType<typeof startGatewayProcess> {
    this.#now = () => new Date();
    const numbers = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
    const place = { APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: this.channel.url };
    return startGatewayProcess(this.shop, { ...place, ...numbers, ...env }, program);
  }

  /** What the owner types in the owner's own chat now. */
  message(words: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    this.#seq += 1;
    return {
      ...{ channel: "whatsapp", account: ASSISTANT, message_id: `WA-${this.#seq}` },
      ...{ sender_id: OWNER_ID, chat_id: OWNER_ID, chat_kind: "private", kind: "text" },
      ...{ text: words, received_at: this.#now().toISOString() },
      ...over,
    };
  }

  /** A message as the channel reads it. */
  read(message: Record<string, unknown>): InboundMessage {
    const read = parseInbound(message);
    return { ...read, chat_id: canonicalId(read.chat_id) ?? read.chat_id };
  }

  /**
   * The part of the channel that decides, without the rest of it, for a test that gives it one message twice: so it is after a stop that came
   * when the reply was out and the message was not closed yet.
   */
  async decisions(): Promise<Decisions> {
    const { home: appHome, system: kernel } = this.shop.at;
    const decisions = new Decisions({
      ...{ kernel, appHome, clock: this.clock, traits: TRAITS, zone: "Europe/Athens" },
      ...{ channel: "whatsapp", ownerChat: OWNER, review: reviewPort(kernel, appHome) },
      note: ({ what, code }) => this.noted.push(`${what} ${code}`),
    });
    await decisions.sendCards();
    return decisions;
  }

  /** Every reply to this message that has come to its chat, in order. The key of a reply has the name of its message in it. */
  repliesTo(message: Record<string, unknown>): string[] {
    const name = messageKey(this.read(message));
    return this.channel
      .arrived()
      .filter(({ key }) => key.includes(name))
      .map(({ text: said }) => said);
  }

  /**
   * Two messages of the owner that were sent at once, where the limit of one reply for each minute holds the second one back. It is read when the
   * reply to the first one has come, one minute later.
   */
  async sendsAtOnce(first: string, second: string): Promise<string> {
    this.channel.script(["late"]);
    const [one, two] = [this.message(first), this.message(second)];
    this.channel.push(one);
    this.channel.push(two);
    await expect.poll(() => this.noted, WAIT).toContain("limit_reached ERR_REPLY_LIMIT");
    this.clock.advance(1_000);
    await expect.poll(() => this.channel.arriveLate(), WAIT).toBe(1);
    // The channel has it when no reply waits any more.
    const wish = { target: "gateway/whatsapp", limit: 50 };
    const rows = () => this.shop.at.system.call("ledger.outbox_pending", wish);
    await expect.poll(rows, WAIT).toEqual([]);
    expect(this.repliesTo(two)).toEqual([]);
    this.clock.advance(60_000);
    await expect.poll(() => this.repliesTo(two).length, WAIT).toBe(1);
    this.clock.advance(60_000);
    return this.repliesTo(two)[0] ?? "";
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

  /** The cards of changes that have come, in order. */
  cards(): SeenCard[] {
    return this.channel.arrived().flatMap(({ text: said }) => {
      const id = /\[(SIS-\d+)\] Ring /u.exec(said)?.[1];
      if (id === undefined) return [];
      return [{ id, code: /approve SIS-\d+ ([A-Z0-9-]{9})`/u.exec(said)?.[1], text: said }];
    });
  }

  /** The card with this place among the cards of changes, when it has come. */
  async card(place = 1): Promise<SeenCard> {
    await expect.poll(() => this.cards().length, WAIT).toBeGreaterThanOrEqual(place);
    const card = this.cards()[place - 1];
    if (card === undefined) throw new Error(`there is no card ${place}`);
    return card;
  }

  /** The owner has read the lines, and says yes with the code of the card. */
  async saysYes(card: SeenCard): Promise<string> {
    await this.asks(`diff ${card.id}`);
    return this.asks(`approve ${card.id} ${card.code}`);
  }
}
