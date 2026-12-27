/**
 * The cards of the kernel's questions when the gateway is killed or its book of cards is damaged (plan §13 function 3; R133). Each number that
 * the owner has seen names one question for good, and each open question has a card. Each case is the real `gateway` process on a real kernel,
 * and a kill is a real SIGKILL.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { type MadeCard, makeCard } from "../../gateways/test/whatsapp/cards.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };

async function cardScene() {
  const channel = await startFakeChannel();
  const shop = await Workshop.open({ keepsSecrets: true });
  onTestFinished(async () => {
    await channel.close();
    await shop.close();
    await closeReplays();
  });
  await shop.scene([says(text("Not asked."))]);
  await setWhatsApp(shop.at.owner, true);
  const env = { APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: channel.url, ...NUMBERS };
  return { shop, channel, env, book: join(shop.at.home, "gateways", "whatsapp", "cards.json") };
}

/** The numbers of the cards that the owner has seen for a question. */
const numbersOf = (channel: FakeChannel, card: MadeCard): string[] =>
  channel
    .arrived()
    .filter((sent) => sent.text.includes(card.short_code))
    .map((sent) => /SIS-\d+/u.exec(sent.text)?.[0] ?? "");

const cardsOf = (channel: FakeChannel, card: MadeCard, count: number) =>
  expect.poll(() => numbersOf(channel, card).length, { timeout: 60_000 }).toBe(count);

describe("the cards, when the gateway is killed or their book is damaged", () => {
  it("a kill before the book has the card gives its number to no second question", async () => {
    const { shop, channel, env, book } = await cardScene();
    const first = await startGatewayProcess(shop, env);
    // stands in: a folder where the book is written, so that the write fails. That is the moment of the kill below, held for as long as needed.
    mkdirSync(`${book}.tmp`, { recursive: true });
    const early = await makeCard(shop.at);
    await expect.poll(() => first.said(), { timeout: 60_000 }).toContain("EISDIR");
    await new Promise((done) => setTimeout(done, 3_000));
    await first.kill();
    rmSync(`${book}.tmp`, { recursive: true });
    // The owner answers the first question at the computer, and a second one is asked.
    await shop.at.owner.call("trust.approval_resolve", {
      approval_id: early.approval_id,
      decision: "denied",
      decided_by: { kind: "owner", id: "owner" },
      decided_by_surface: "tui",
      decision_revision: 0,
      decided_utc: new Date().toISOString(),
    });
    const late = await makeCard(shop.at);
    const second = await startGatewayProcess(shop, env);
    await cardsOf(channel, late, 1);
    expect(numbersOf(channel, early)).not.toContain(numbersOf(channel, late)[0]);
    await second.stop();
  });

  it("a damaged book is put beside, the gateway starts, and an open question gets a card with a new number", async () => {
    const { shop, channel, env, book } = await cardScene();
    const first = await startGatewayProcess(shop, env);
    const open = await makeCard(shop.at);
    await cardsOf(channel, open, 1);
    expect(numbersOf(channel, open)).toEqual(["SIS-1"]);
    await expect.poll(() => readFileSync(book, "utf8")).toContain(open.approval_id);
    await first.kill();
    writeFileSync(book, readFileSync(book, "utf8").slice(0, -20));
    const second = await startGatewayProcess(shop, env);
    await cardsOf(channel, open, 2);
    expect(numbersOf(channel, open)).toEqual(["SIS-1", "SIS-2"]);
    expect(
      readdirSync(dirname(book)).filter((name) => name.startsWith("cards.json.damaged-")),
    ).toHaveLength(1);
    // A second start makes no third card.
    await second.kill();
    const third = await startGatewayProcess(shop, env);
    const next = await makeCard(shop.at);
    await cardsOf(channel, next, 1);
    expect(numbersOf(channel, next)).toEqual(["SIS-3"]);
    expect(numbersOf(channel, open)).toHaveLength(2);
    await third.stop();
  });
});
