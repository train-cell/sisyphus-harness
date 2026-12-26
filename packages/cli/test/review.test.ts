/**
 * The changes that wait for the owner, on WhatsApp (plan §13 function 3, H15; R3). The channel, the kernel and the changes are real: a change
 * is proposed, gated and put before the owner in the kernel of the workshop, and the phone reads it through the port of the CLI. The gate's
 * word comes from the support (`probeWord`, a stand-in for the gate that runs for hours). A device never decides a change here: the test checks
 * that the change is still as it was after each command.
 */
import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { codeOf } from "../../gateways/src/whatsapp/review.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { reviewPort } from "../src/gateway/review.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "./support/changes.ts";
import { Workshop } from "./support/workshop.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const OTHER_ID = "15555550102@s.whatsapp.net";
const GROUP_ID = "120363000000000001@g.us";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const CORE_ANSWER = "core answer";

let shop: Workshop;
let changes: Changes;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  seq = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await shop.close();
});

/** A change that the owner has to decide: proposed, gated, and put before the owner. */
async function waiting(
  id: string,
  texts: Record<string, string>,
  artifact = SETTING,
): Promise<void> {
  await changes.propose(id, artifact, texts);
  await changes.decide(id, "accept");
  await changes.step("promotion.start_shadow", id, projectId(shop.root));
}

/** The channel of the owner's chat, reading the changes of the kernel through the port of the CLI. */
async function start(): Promise<void> {
  running = await startWhatsapp({
    kernel: shop.at.system,
    appHome: shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    // stands in: the core's answer to a free text, which these tests do not run: they check only that no change is decided by it.
    answer: async () => CORE_ANSWER,
    projects: async () => [{ project_id: projectId(shop.root), name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
    review: reviewPort(shop.at.system, shop.at.home),
  });
}

function from(words: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

/** Everything the channel has sent to the owner, in one text. */
const reply = (): string =>
  channel
    .arrived()
    .map((delivery) => delivery.text)
    .join("\n");

/** The digest of the change that the kernel holds now, and its status. */
async function stateOf(id: string): Promise<{ status: string; sha256: string }> {
  const { status } = (await shop.at.system.call("promotion.rollout", {
    candidate_id: id,
  })) as unknown as { status: string };
  const page = (await shop.at.system.call("promotion.candidates", {
    limit: 100,
    cursor: null,
    artifact_id: SETTING,
  })) as unknown as { items: { candidate: { candidate_id: string; candidate_sha256: string } }[] };
  const found = page.items.find((item) => item.candidate.candidate_id === id);
  return { status, sha256: found?.candidate.candidate_sha256 ?? "" };
}

/** The messages that carry a card with this word: a card is one message, in both languages. */
const cardsOf = (word: string): string[] =>
  channel
    .arrived()
    .map((delivery) => delivery.text)
    .filter((text) => text.includes(word));

/** The number of the card of a change: the card names its change in the approve command. */
async function numberOf(candidateId: string): Promise<string> {
  await expect.poll(() => cardsOf(`evolve approve ${candidateId}`).length).toBeGreaterThan(0);
  const card = cardsOf(`evolve approve ${candidateId}`)[0] ?? "";
  const number = /\[SIS-(\d+)\]/u.exec(card)?.[1];
  if (number === undefined) throw new Error("the card has no number");
  return number;
}

/** Sends a command, so that the cards are made, and waits until its answer has come. */
async function say(words: string, over: Record<string, unknown> = {}): Promise<void> {
  const before = channel.arrived().length;
  channel.push(from(words, over));
  await expect.poll(() => channel.arrived().length).toBeGreaterThan(before);
}

describe("a change that waits for the owner", () => {
  it("gets one card, with its number, its ring and its facts, and no second card", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1] Ring 2A");
    expect(reply()).toContain("regression suite OK");
    await say("/status");
    await say("/status");
    expect(cardsOf("Ring 2A")).toHaveLength(1);
  });

  it("diff SIS-1 shows the lines of the change", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await say("diff SIS-1");
    await expect.poll(() => reply()).toContain("The lines of [SIS-1]:");
    expect(reply()).toContain("compaction.json");
    expect(reply()).toMatch(/\+\s*"trigger_ratio": 0\.6/u);
  });

  it("diff of a change too big for a message says so, and names the computer", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const long = ruleOf(...Array.from({ length: 60 }, (_, i) => `Κανόνας ${i} με αρκετές λέξεις`));
    await waiting("cand-big", long, RULE);
    await start();
    await say("/status");
    const n = await numberOf("cand-big");
    await say(`diff SIS-${n}`);
    await expect.poll(() => reply()).toContain("are too big");
    expect(reply()).toContain(`${BRAND.command} evolve show cand-big`);
  });

  it("approve with the right code says what to type at the computer, and the change stays as it was", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const before = await stateOf("cand-one");
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await say(`approve SIS-1 ${codeOf(before.sha256)}`);
    await expect.poll(() => reply()).toContain(`${BRAND.command} evolve approve cand-one`);
    expect(await stateOf("cand-one")).toEqual(before);
  });

  it("a wrong code, a missing code and a reject without a reason change nothing", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const before = await stateOf("cand-one");
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await say("approve SIS-1 0000-0000");
    await expect.poll(() => reply()).toContain("The code is not the one of [SIS-1]");
    await say("approve SIS-1");
    await say("reject SIS-1");
    await expect.poll(() => reply()).toContain("Say the reason: `reject SIS-1 <reason>`");
    expect(await stateOf("cand-one")).toEqual(before);
  });

  it("a change of another person, a quoted answer, a forwarded text and a group change nothing", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const before = await stateOf("cand-one");
    const code = codeOf(before.sha256);
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    const seen = channel.arrived().length;
    channel.push(from(`approve SIS-1 ${code}`, { sender_id: OTHER_ID, chat_id: OTHER_ID }));
    channel.push(from(`approve SIS-1 ${code}`, { reply_to: "WA-1" }));
    channel.push(from(`approve SIS-1 ${code}`, { forwarded: true }));
    channel.push(
      from(`approve SIS-1 ${code}`, { chat_kind: "group", chat_id: GROUP_ID, sender_id: OWNER_ID }),
    );
    await expect.poll(() => channel.arrived().length).toBeGreaterThan(seen);
    expect(reply()).not.toContain("The phone cannot decide [SIS-1]");
    expect(await stateOf("cand-one")).toEqual(before);
  });

  it("a card that the owner has answered at the computer is closed here, and is not answered as yes", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const before = await stateOf("cand-one");
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await changes.yes("cand-one");
    expect((await stateOf("cand-one")).status).toBe("approved");
    await say(`approve SIS-1 ${codeOf(before.sha256)}`);
    await expect.poll(() => reply()).toContain("is already decided");
    expect((await stateOf("cand-one")).status).toBe("approved");
  });

  it("the card is not sent again after a restart of the channel", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await running?.close();
    running = undefined;
    await start();
    await say("/status");
    await say("/status");
    expect(cardsOf("Ring 2A")).toHaveLength(1);
  });

  it("the Greek words are answered in Greek", async () => {
    await waiting("cand-one", settingOf(0.6, 900));
    const before = await stateOf("cand-one");
    await start();
    await say("/status");
    await expect.poll(() => reply()).toContain("[SIS-1]");
    await say(`ενέκρινε SIS-1 ${codeOf(before.sha256)}`);
    await expect.poll(() => reply()).toContain("Το τηλέφωνο δεν αποφασίζει για το [SIS-1]");
    expect(reply()).toContain(`${BRAND.command} evolve approve cand-one`);
  });

  it("rollback names the computer command that takes a change back, and a foreign sender is refused", async () => {
    await start();
    await say(`rollback ${SETTING}`);
    // `undo` takes a CHANGE, not an artifact: the reply says where the change is listed, and names `undo CHANGE`.
    await expect.poll(() => reply()).toContain(`${BRAND.command} undo CHANGE`);
    expect(reply()).toContain(`${BRAND.command} history --changes`);
    expect(reply()).not.toContain(`${BRAND.command} undo ${SETTING}`);
    channel.push(from(`rollback ${SETTING}`, { sender_id: OTHER_ID, chat_id: OTHER_ID }));
    // A foreign sender gets no answer: an owner's command after it shows that the channel has taken the message.
    await say("/status");
    expect(reply().match(/undo /g)).toHaveLength(1);
  });
});
