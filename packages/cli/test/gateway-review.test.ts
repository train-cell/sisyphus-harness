/**
 * The changes that wait for the owner, from the `gateway` process (plan §13 function 3; R3). Each case has a workshop of its own with one real
 * change in the kernel: proposed, gated and put before the owner. The process reads it through the played channel, and the owner's words go
 * to it as messages. The phone decides nothing: an answer says what to type at the computer, the change stays as it was, and the kernel's
 * record of the change is read back after every answer. The owner's decision at the computer goes through the owner's client, as it does
 * there.
 */
import { BRAND } from "@harness/protocol";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { codeOf } from "../../gateways/src/whatsapp/review.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { projectId } from "../src/work/project.ts";
import {
  Changes,
  placeOf,
  RULE,
  ruleOf,
  SETTING,
  settingOf,
  type Texts,
} from "./support/changes.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop } from "./support/workshop.ts";

// The gateway, the kernel and the change are real; a whole case starts a kernel and a process, which takes its time.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
const OWNER_ID = `${OWNER}@s.whatsapp.net`;
const SMALL = "cand-review-small";
const BIG = "cand-review-big";
const CORE = "cand-review-core";

/** What the owner types in the owner's own chat, at the time of the call. */
function ownerSays(text: string) {
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${Math.random().toString(36).slice(2)}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: new Date().toISOString(),
  };
}

/** The status and the digest of a change, read back from the kernel: the record of the change as the kernel keeps it. */
async function recordOf(shop: Workshop, id: string, artifact: string) {
  const { status, reason, before_sha256, later } = (await shop.at.system.call("promotion.rollout", {
    candidate_id: id,
  })) as unknown as {
    status: string;
    reason: string | null;
    before_sha256: string | null;
    later: string[];
  };
  const page = (await shop.at.system.call("promotion.candidates", {
    limit: 100,
    cursor: null,
    artifact_id: artifact,
  })) as unknown as { items: { candidate: { candidate_id: string; candidate_sha256: string } }[] };
  const found = page.items.find((item) => item.candidate.candidate_id === id);
  return {
    status,
    reason,
    before_sha256,
    later,
    sha256: found?.candidate.candidate_sha256 ?? "",
  };
}

/**
 * One real change that waits for the owner, in a workshop of its own, and the gateway process that reads it. The change is proposed, gated
 * and shadowed, as the owner's review tests make it; the process starts with it waiting, so the card is sent by the program.
 */
async function waitingChange(
  id: string,
  artifact: string,
  texts: Texts,
  ring: "ring_1" | "ring_2a" = "ring_2a",
) {
  const shop = await Workshop.open({ keepsSecrets: true });
  // The gateway runs in a real project folder with one commit; without it `--project` names no folder.
  await shop.scene([says(text("Γεια σου."))]);
  const channel: FakeChannel = await startFakeChannel();
  const changes = await Changes.in(shop);
  await changes.propose(id, artifact, texts, `case-${id}`, placeOf(artifact, ring));
  // A ring 1 change needs the receipt of the plugin kit before the gate decides; the kernel runs the kit itself.
  if (ring === "ring_1") await shop.at.system.call("promotion.check_part", { candidate_id: id });
  await changes.decide(id, "accept");
  await changes.step("promotion.start_shadow", id, projectId(shop.root));
  await setWhatsApp(shop.at.owner, true);
  const gateway = await startGatewayProcess(shop, {
    APP_GATEWAY_MODE: "mock",
    APP_WHATSAPP_MOCK_URL: channel.url,
    ...NUMBERS,
  });
  onTestFinished(async () => {
    await gateway.stop();
    await channel.close();
    await shop.close();
  });
  expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
  return { shop, changes, channel };
}

/** The card of the change: its number, and the text of the card, once it has arrived. */
async function cardOf(channel: FakeChannel): Promise<{ id: string; text: string }> {
  await expect
    .poll(() => channel.arrived().some((message) => message.text.includes("SIS-")), {
      timeout: 60_000,
    })
    .toBe(true);
  const text = channel.arrived().find((message) => message.text.includes("SIS-"))?.text ?? "";
  return { id: /\[(SIS-\d+)\]/.exec(text)?.[1] ?? "", text };
}

/** The owner says a message; the reply that has `words` is the one that comes after it. */
async function ownerAsks(channel: FakeChannel, message: string, words: string): Promise<string> {
  const before = channel.arrived().filter((item) => item.text.includes(words)).length;
  channel.push(ownerSays(message));
  await expect
    .poll(() => channel.arrived().filter((item) => item.text.includes(words)).length, {
      timeout: 60_000,
    })
    .toBeGreaterThan(before);
  return (
    channel
      .arrived()
      .filter((item) => item.text.includes(words))
      .at(-1)?.text ?? ""
  );
}

describe("a change that waits for the owner, from the gateway process (function 3)", () => {
  it("a change that waits gets one card, with its number and its ring, and no second card", async () => {
    const { channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const card = await cardOf(channel);
    expect(card.id).not.toBe("");
    // Every word is a person's: the kind of the change as the terminal says it, and no name that only the program uses.
    expect(card.text).toContain(`[${card.id}] Ring 2A, setting for a model · `);
    expect(card.text).toContain(`[${card.id}] Ring 2A, ρύθμιση για ένα μοντέλο · `);
    expect(card.text).not.toMatch(/[a-z]_[a-z0-9]/);
    // Some seconds later the program has not sent the same change again.
    await new Promise((done) => setTimeout(done, 5_000));
    expect(channel.arrived().filter((item) => item.text.includes("SIS-"))).toHaveLength(1);
  });

  it("diff shows the lines of the change", async () => {
    const { channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const { id } = await cardOf(channel);
    const lines = await ownerAsks(channel, `diff ${id}`, `The lines of [${id}]`);
    expect(lines).toContain("compaction.json");
  });

  it("the lines of the change are not shown in the chat of somebody else, also not to the owner's own account there", async () => {
    const { channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const { id } = await cardOf(channel);
    const other = "15555550101@s.whatsapp.net";
    channel.push({ ...ownerSays(`diff ${id}`), chat_id: other });
    const there = () =>
      channel.arrived().filter(({ chat_id }) => chat_id.startsWith("15555550101"));
    await expect.poll(() => there().length, { timeout: 60_000 }).toBe(1);
    expect(there()[0]?.text).toContain(say("refused_foreign", "en"));
    expect(there()[0]?.text).not.toContain("compaction.json");
  });

  it("a change too big for a message says so, and names the computer", async () => {
    const many = Array.from({ length: 60 }, (_, line) => `a line of the rule ${line}`);
    const { channel } = await waitingChange(BIG, RULE, ruleOf(...many));
    const { id } = await cardOf(channel);
    const reply = await ownerAsks(channel, `diff ${id}`, `[${id}] are not shown here`);
    expect(reply).toContain("they are too big");
    expect(reply).toContain(`${BRAND.command} evolve show ${BIG}`);
  });

  it("approve with the right code is said at the computer, and the change stays as it was", async () => {
    const { shop, channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const { id } = await cardOf(channel);
    const before = await recordOf(shop, SMALL, SETTING);
    const live = await shop.at.system.call("store.list_artifacts", { limit: 200 });
    const reply = await ownerAsks(
      channel,
      `approve ${id} ${codeOf(before.sha256)}`,
      `The phone cannot decide [${id}]`,
    );
    expect(reply).toContain(`${BRAND.command} evolve approve ${SMALL}`);
    // The record of the change, as the kernel keeps it, is the same after the answer: the phone decided nothing.
    expect(await recordOf(shop, SMALL, SETTING)).toEqual(before);
    expect(live).toBeDefined();
  });

  it("reject without a reason is refused, and reject with a reason is said at the computer, and nothing changes", async () => {
    const { shop, channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const { id } = await cardOf(channel);
    const before = await recordOf(shop, SMALL, SETTING);
    const refused = await ownerAsks(channel, `reject ${id}`, "Say the reason");
    expect(refused).toContain(`reject ${id} <reason>`);
    const said = await ownerAsks(
      channel,
      `reject ${id} the wording is wrong`,
      `The phone cannot decide [${id}]`,
    );
    expect(said).toContain(`${BRAND.command} evolve reject ${SMALL}`);
    expect(await recordOf(shop, SMALL, SETTING)).toEqual(before);
  });

  it("rollback is decided at the computer, and nothing is rolled back here", async () => {
    const { shop, channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    await cardOf(channel);
    const before = await recordOf(shop, SMALL, SETTING);
    const reply = await ownerAsks(
      channel,
      `rollback ${SETTING}`,
      "A rollback is decided at your computer",
    );
    expect(reply).toContain(SETTING);
    expect(await recordOf(shop, SMALL, SETTING)).toEqual(before);
  });

  it("a second answer to the same card is said the same way; after the computer decides, the old card is closed here", async () => {
    const { shop, changes, channel } = await waitingChange(SMALL, SETTING, settingOf(0.6, 900));
    const { id } = await cardOf(channel);
    const { sha256 } = await recordOf(shop, SMALL, SETTING);
    const first = await ownerAsks(
      channel,
      `approve ${id} ${codeOf(sha256)}`,
      `The phone cannot decide [${id}]`,
    );
    const second = await ownerAsks(
      channel,
      `approve ${id} ${codeOf(sha256)}`,
      `The phone cannot decide [${id}]`,
    );
    expect(second).toBe(first);
    // The owner decides at the computer: the kernel rejects the change. The old card is answered as a closed change.
    await changes.reject(SMALL);
    const closed = await ownerAsks(
      channel,
      `approve ${id} ${codeOf(sha256)}`,
      `[${id}] is already decided`,
    );
    expect(closed).toContain("Nothing is changed here");
    const record = await recordOf(shop, SMALL, SETTING);
    expect(record.status).toBe("rejected");
    expect(record.reason).toBe("NOT_WANTED");
  });

  it("a change of the core (ring 1) has a card that says the owner merges it, and an approve is never merged here", async () => {
    const { shop, channel } = await waitingChange(
      CORE,
      RULE,
      ruleOf("a line of the core"),
      "ring_1",
    );
    const card = await cardOf(channel);
    expect(card.text).toContain("Ring 1, lines for the model");
    expect(card.text).toContain("The owner merges this change at the computer");
    const { id } = card;
    const { sha256 } = await recordOf(shop, CORE, RULE);
    const before = await recordOf(shop, CORE, RULE);
    const reply = await ownerAsks(
      channel,
      `approve ${id} ${codeOf(sha256)}`,
      `[${id}] is a change of the core`,
    );
    expect(reply).toContain("The phone never merges it");
    expect(reply).not.toContain("ERR_");
    expect(await recordOf(shop, CORE, RULE)).toEqual(before);
  });

  it("a change of the core that the gate decides alone is refused by the kernel with ERR_OWNER_MERGES, and nothing moves", async () => {
    const shop = await Workshop.open({ keepsSecrets: true });
    onTestFinished(() => shop.close());
    const changes = await Changes.in(shop);
    const place = placeOf(RULE, "ring_1");
    await changes.propose(CORE, RULE, ruleOf("a line of the core"), `case-${CORE}`, place);
    await shop.at.system.call("promotion.check_part", { candidate_id: CORE });
    await changes.decide(CORE, "accept", "automatic");
    const before = await recordOf(shop, CORE, RULE);
    await expect(
      changes.step("promotion.start_shadow", CORE, projectId(shop.root)),
    ).rejects.toMatchObject({ code: "ERR_OWNER_MERGES" });
    expect(await recordOf(shop, CORE, RULE)).toEqual(before);
  });
});
