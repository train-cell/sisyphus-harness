/**
 * The owner takes a change of the harness back from WhatsApp, in two steps (plan §13 function 3, D67; R3). The channel runs here, on a real
 * kernel with real changes that are in use. Each case says what the owner hears, and what the kernel has afterwards.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VoiceFlags, VoiceProgram } from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import { describe, expect, it, vi } from "vitest";
import type { InboundMessage } from "../../gateways/src/core/types.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { shortChange } from "../src/history/about.ts";
import { placeOf, RULE, ruleOf, SETTING, settingOf } from "./support/changes.ts";
import { CORE_ANSWER, OTHER_ID, OwnerPhone } from "./support/owner-phone.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const ONE = "cand-one";
const TWO = "cand-two";
const MINUTE = 60_000;
/** The question ends with these words, in each language. */
const ASKS = { en: say("undo_say_yes", "en"), el: say("undo_say_yes", "el") } as const;
const shortOf = (id: string): { id: string } => ({ id: shortChange(id) });

const SPEECH = fileURLToPath(
  new URL("../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
const HEARS: ConstructorParameters<typeof VoiceFlags>[0][number] = {
  ...{ flag_id: "voice.hear", model_id: "*", times_fired_30d: 0, proven_benefit: false },
  value: { kind: "switch", value: true },
  default_value: { kind: "switch", value: false },
  updated_at: "2026-12-25T07:00:00Z",
};
/** stands in: the speech program, which needs a model that the owner installs. It hears these words in each note. */
const hears = (words: string): Parameters<OwnerPhone["starts"]>[2] => ({
  program: new VoiceProgram({
    command: [process.execPath, SPEECH],
    env: { STAND_IN_TEXT: words, STAND_IN_LANGUAGE: "el" },
  }),
  flags: async () => new VoiceFlags([HEARS]),
  fetchSound: async () => new Uint8Array([79, 103, 103, 83]),
});

/** A phone that answers for the owner, with one change that is in use, and the channel. */
async function inUse(perMinute?: number) {
  const phone = await OwnerPhone.open();
  const device = await phone.pairs();
  await phone.changes.tried(ONE, SETTING, settingOf(0.6, 900));
  await phone.starts(undefined, perMinute);
  return { phone, device };
}

describe("taking a change back from the phone", () => {
  it("rollback names the change and does nothing, and the yes after it takes the change back", async () => {
    const { phone } = await inUse();
    const live = phone.changes.liveFile(SETTING, "compaction.json");
    expect(readFileSync(live, "utf8")).toContain("0.6");
    const asked = await phone.asks(`rollback ${ONE}`);
    expect(asked).toContain(`[${shortChange(ONE)}]`);
    expect(asked).toContain(`Ring 2A, setting for a model, ${SETTING}`);
    expect(asked).toContain(ASKS.en);
    expect(await phone.status(ONE)).toBe("promoted");
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
    expect(await phone.changes.story(ONE)).toMatchObject({
      status: "rolled_back",
      reason: "OWNER_UNDO",
    });
    expect(existsSync(live) && readFileSync(live, "utf8").includes("0.6")).toBe(false);
    // The yes is used up: a second one is a text like any other, and a second rollback has nothing to take back.
    expect(await phone.asks("yes")).toContain(CORE_ANSWER);
    expect(await phone.asks(`rollback ${ONE}`)).toContain(say("undo_over", "en", shortOf(ONE)));
  });

  it("a card, a part and the beginning of a number name a change too, also in Greek", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, settingOf(0.6, 900));
    await phone.starts();
    const card = await phone.card();
    expect(await phone.asks(`rollback ${card.id}`)).toContain(
      say("undo_waits", "en", shortOf(ONE)),
    );
    expect(await phone.saysYes(card)).toContain("Approved: ");
    for (const name of [card.id, SETTING, shortChange(ONE)])
      expect(await phone.asks(`αναίρεσε ${name}`), name).toContain(ASKS.el);
    expect(await phone.asks("ναι")).toContain(say("undo_done", "el", shortOf(ONE)));
    expect(await phone.status(ONE)).toBe("rolled_back");
    expect(await phone.asks("rollback SIS-99")).toContain(say("refused_unknown", "en"));
    expect(await phone.asks("rollback cand-nobody")).toContain("I know no change “cand-nobody”");
  });

  it("a spoken yes takes nothing back and begins no task: the owner hears to type it, with the question once more, and the typed one counts", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried(ONE, SETTING, settingOf(0.6, 900));
    await phone.starts(undefined, undefined, hears("Ναι."));
    const note = { kind: "voice", text: undefined, media_ref: "media-1" };
    await phone.asks(`αναίρεσε ${ONE}`);
    const spoken = phone.message("", note);
    phone.channel.push(spoken);
    const heard = () => phone.repliesTo(spoken).join("\n");
    await expect.poll(heard, { timeout: 60_000 }).toContain(say("word_not_typed", "el"));
    expect(heard()).toContain(ASKS.el);
    expect(heard()).not.toContain(CORE_ANSWER);
    expect(await phone.status(ONE)).toBe("promoted");
    expect(await phone.asks("ναι")).toContain(say("undo_done", "el", shortOf(ONE)));
    expect(await phone.status(ONE)).toBe("rolled_back");
  });

  it("a beginning that fits two changes takes none of them", async () => {
    const { phone } = await inUse();
    await phone.changes.tried(TWO, RULE, ruleOf("Γράψε σύντομα."));
    expect(await phone.asks("rollback cand")).toContain(say("undo_many", "en", { typed: "cand" }));
    expect(await phone.asks("yes")).toContain(CORE_ANSWER);
  });

  it("the later changes of the same part are named, and they go back with it", async () => {
    const { phone } = await inUse();
    await phone.changes.tried(TWO, SETTING, settingOf(0.5, 800));
    const asked = await phone.asks(`rollback ${ONE}`);
    expect(asked).toContain(say("undo_later", "en"));
    expect(asked).toContain(`- [${shortChange(TWO)}] `);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
    expect([await phone.status(ONE), await phone.status(TWO)]).toEqual([
      "rolled_back",
      "rolled_back",
    ]);
  });

  it("a later change that came in after the question is not taken back with a yes that did not name it", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    await phone.changes.tried(TWO, SETTING, settingOf(0.5, 800));
    const again = await phone.asks("yes");
    expect(again).toContain(say("undo_again", "en"));
    expect(again).toContain(`- [${shortChange(TWO)}] `);
    expect([await phone.status(ONE), await phone.status(TWO)]).toEqual(["promoted", "promoted"]);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
    expect(await phone.status(TWO)).toBe("rolled_back");
  });
});

describe("a yes to a rollback", () => {
  it("counts for ten minutes, on the clock of the computer and on the one of the phone", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    phone.clock.advance(11 * MINUTE);
    expect(await phone.asks("yes")).toContain(say("undo_late", "en", shortOf(ONE)));
    await phone.asks(`rollback ${ONE}`);
    // The message lay in a phone that had no connection, and its own time says so.
    const late = new Date(phone.clock.now().getTime() + 11 * MINUTE).toISOString();
    expect(await phone.asks("yes", { received_at: late })).toContain(
      say("undo_late", "en", shortOf(ONE)),
    );
    await phone.asks(`rollback ${ONE}`);
    phone.clock.advance(-11 * MINUTE);
    const now = new Date(phone.clock.now().getTime() + 11 * MINUTE).toISOString();
    expect(await phone.asks("yes", { received_at: now })).toContain(
      say("undo_late", "en", shortOf(ONE)),
    );
    expect(await phone.status(ONE)).toBe("promoted");
    await phone.asks(`rollback ${ONE}`);
    phone.clock.advance(9 * MINUTE);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
  });

  it("a no ends it, and a yes that comes later is about nothing", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    expect(await phone.asks("όχι")).toContain(say("undo_dropped", "el"));
    expect(await phone.asks("ναι")).toContain(CORE_ANSWER);
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("counts from the owner in the owner's own chat only, and not as a quote, a forwarded text or an edit", async () => {
    const { phone } = await inUse();
    // Another chat of the owner gets no question.
    expect(await phone.asks(`rollback ${ONE}`, { chat_id: OTHER_ID })).toContain(
      say("refused_owner_only", "en"),
    );
    expect(await phone.asks("yes")).toContain(CORE_ANSWER);
    await phone.asks(`rollback ${ONE}`);
    phone.channel.push(phone.message("yes", { sender_id: OTHER_ID, chat_id: OTHER_ID }));
    phone.channel.push(phone.message("yes", { sender_id: OTHER_ID }));
    phone.channel.push(
      phone.message("yes", { chat_id: "120363000000000001@g.us", chat_kind: "group" }),
    );
    expect(await phone.asks("yes", { reply_to: "WA-1" })).toContain(say("refused_quote", "en"));
    expect(await phone.status(ONE)).toBe("promoted");
    // Each one right after its question, so nothing else keeps it from counting.
    for (const [over, heard] of [
      [{ forwarded: true }, CORE_ANSWER],
      [{ kind: "edited" }, "I do not read a change of an earlier message"],
    ] as const) {
      expect(await phone.asks(`rollback ${ONE}`)).toContain(ASKS.en);
      expect(await phone.asks("yes", over)).toContain(heard);
      expect(await phone.status(ONE)).toBe("promoted");
    }
  });

  it("a yes that was written before the question does not count", async () => {
    const { phone } = await inUse();
    const early = phone.clock.now().toISOString();
    phone.clock.advance(MINUTE);
    await phone.asks(`rollback ${ONE}`);
    expect(await phone.asks("yes", { received_at: early })).toContain(CORE_ANSWER);
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("two messages at once, the rollback and its yes, do nothing: the question had not come yet", async () => {
    const { phone } = await inUse();
    const [ask, yes] = [phone.message(`rollback ${ONE}`), phone.message("yes")];
    phone.channel.script(["late"]);
    phone.channel.push(ask);
    phone.channel.push(yes);
    await expect
      .poll(async () => {
        const wish = { target: "gateway/whatsapp", limit: 50 };
        const rows = await phone.shop.at.system.call("ledger.outbox_pending", wish);
        return JSON.stringify(rows).includes(say("undo_again", "en"));
      })
      .toBe(true);
    expect(await phone.status(ONE)).toBe("promoted");
    await expect.poll(() => phone.channel.arriveLate(), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => phone.repliesTo(yes).length, { timeout: 60_000 }).toBe(1);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
  });

  it("does not count when it was there before the question, also when it is read after it", async () => {
    const { phone } = await inUse(1);
    expect(await phone.sendsAtOnce(`rollback ${ONE}`, "yes")).toContain(say("undo_again", "en"));
    expect(await phone.status(ONE)).toBe("promoted");
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
  });

  it("a message that came after the question makes it ask once more", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    // The card of another change comes to the same chat, and it asks for something too.
    await phone.waits(TWO, RULE, ruleOf("Γράψε σύντομα."));
    await phone.card();
    expect(await phone.asks("yes")).toContain(say("undo_again", "en"));
    expect(await phone.status(ONE)).toBe("promoted");
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
    expect(await phone.status(TWO)).toBe("awaiting_approval");
  });

  it("words of which nobody knows yet whether they came stand behind the question too", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    // The answer of the core comes to the chat, and it can end with a question of its own. The channel does not say that it has it.
    phone.channel.cannotTell(true);
    phone.channel.script(["answer-lost"]);
    await phone.asks("What is new?");
    const yes = phone.message("yes");
    phone.channel.push(yes);
    const wish = { target: "gateway/whatsapp", limit: 50 };
    const rows = () => phone.shop.at.system.call("ledger.outbox_pending", wish);
    await expect.poll(async () => (await rows()).length, { timeout: 60_000 }).toBe(2);
    expect(await phone.status(ONE)).toBe("promoted");
    phone.channel.cannotTell(false);
    await expect.poll(() => phone.repliesTo(yes), { timeout: 60_000 }).toHaveLength(1);
    expect(phone.repliesTo(yes)[0]).toContain(say("undo_again", "en"));
  });

  it("a yes behind a rollback that found nothing is no yes to the question before", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    phone.channel.script(["late"]);
    const [other, yes] = [phone.message("rollback nothing-like-it"), phone.message("yes")];
    phone.channel.push(other);
    phone.channel.push(yes);
    await expect.poll(() => phone.channel.arriveLate(), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => phone.repliesTo(yes), { timeout: 60_000 }).toHaveLength(1);
    expect(phone.repliesTo(yes)[0]).not.toContain(say("undo_done", "en", shortOf(ONE)));
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("the yes that got the question once more is no yes to it, also when it is handled again", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried(ONE, SETTING, settingOf(0.6, 900));
    const decisions = await phone.decisions();
    const asked = phone.read(phone.message(`rollback ${ONE}`));
    await decisions.rollback(asked, ONE, "en");
    // The question has not come yet, so the yes gets it again.
    const yes = phone.read(phone.message("yes"));
    const keptMs = phone.clock.now().getTime();
    const handled = () => decisions.answerWord(yes, keptMs, "yes", "en");
    const again = await handled();
    if (again === undefined || typeof again === "string") throw new Error(again);
    expect(again.text).toContain(say("undo_again", "en"));
    phone.clock.advance(1_000);
    decisions.arrived(`${again.key}/1`);
    expect(await handled()).toEqual(again);
    expect(await phone.status(ONE)).toBe("promoted");
    phone.clock.advance(1_000);
    const next = phone.read(phone.message("yes"));
    expect(await decisions.answerWord(next, keptMs + 2_000, "yes", "en")).toContain(
      say("undo_done", "en", shortOf(ONE)),
    );
  });

  it("a yes in time that is read after a stop hears that the time is over, and not that it came late", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    await phone.stops();
    const yes = phone.message("yes");
    phone.channel.push(yes);
    phone.clock.advance(11 * MINUTE);
    await phone.starts();
    await expect.poll(() => phone.repliesTo(yes), { timeout: 60_000 }).toHaveLength(1);
    expect(phone.repliesTo(yes)[0]).toContain("The ten minutes for your answer were over");
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("a yes that was there before the question is none to it, also when the clock was set back in between", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried(ONE, SETTING, settingOf(0.6, 900));
    const decisions = await phone.decisions();
    const [ask, yes] = [phone.message(`rollback ${ONE}`), phone.message("yes")].map((one) =>
      phone.read(one),
    ) as [InboundMessage, InboundMessage];
    const keptMs = phone.clock.now().getTime();
    const question = await decisions.rollback(ask, ONE, "en");
    if (typeof question === "string") throw new Error(question);
    phone.clock.advance(-30_000);
    decisions.arrived(`${question.key}/1`);
    expect(await decisions.answerWord(yes, keptMs, "yes", "en")).toMatchObject({
      text: expect.stringContaining(say("undo_again", "en")),
    });
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("a yes to a reminder takes no change back, and a yes to a rollback keeps no reminder", async () => {
    const { phone } = await inUse();
    await phone.asks("remind me tomorrow at 9 to water the plants");
    await phone.asks(`rollback ${ONE}`);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
    expect(await phone.asks("list my reminders")).not.toContain("water the plants");
    await phone.changes.tried(TWO, RULE, ruleOf("Γράψε σύντομα."));
    await phone.asks(`rollback ${TWO}`);
    await phone.asks("remind me tomorrow at 10 to call the bank");
    await phone.asks("yes");
    expect(await phone.asks("list my reminders")).toContain("call the bank");
    expect(await phone.status(TWO)).toBe("promoted");
  });

  it("a question that waits for its yes is there again after a restart", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    await phone.stops();
    await phone.starts();
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
  });
});

describe("a change that the phone does not take back", () => {
  it("one whose files somebody has edited goes to the computer, and the words of that person stay", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    const live = phone.changes.liveFile(SETTING, "compaction.json");
    const mine = readFileSync(live, "utf8").replace("0.6", "0.65");
    writeFileSync(live, mine);
    const command = `${BRAND.command} undo ${shortChange(ONE)}`;
    expect(await phone.asks("yes")).toContain(
      say("undo_edited", "en", { ...shortOf(ONE), command }),
    );
    expect(phone.noted).toContain("answer_failed ERR_HUMAN_DRIFT_DETECTED");
    expect(readFileSync(live, "utf8")).toBe(mine);
    expect(await phone.status(ONE)).toBe("promoted");
  });

  it("one of the core, and one that the gate still tries, go to the computer", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.propose(ONE, SETTING, settingOf(0.6, 900));
    await phone.changes.propose(
      TWO,
      RULE,
      ruleOf("a line"),
      `case-${TWO}`,
      placeOf(RULE, "ring_1"),
    );
    await phone.starts();
    for (const id of [ONE, TWO]) {
      const command = `${BRAND.command} undo ${shortChange(id)}`;
      expect(await phone.asks(`rollback ${id}`), id).toContain(
        say("undo_at_computer", "en", { ...shortOf(id), command }),
      );
    }
    expect(await phone.asks("yes")).toContain(CORE_ANSWER);
  });

  it("a device whose mark the owner has taken back takes nothing back, also when its question waits already", async () => {
    const { phone, device } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    const { owner } = phone.shop.at;
    await owner.call("trust.device_pair", { device_id: device, acts_for_owner: false });
    const command = `${BRAND.command} undo ${shortChange(ONE)}`;
    expect(await phone.asks("yes")).toContain(
      say("change_no_right", "en", { ...shortOf(ONE), command }),
    );
    expect(await phone.status(ONE)).toBe("promoted");
    expect(await phone.asks(`rollback ${ONE}`)).toContain(`${BRAND.command} undo CHANGE`);
  });

  it("one that somebody has taken back at the computer meanwhile is over", async () => {
    const { phone } = await inUse();
    await phone.asks(`rollback ${ONE}`);
    const undo = { command_id: "at-the-computer", candidate_id: ONE, reason: "OWNER_UNDO" };
    await phone.shop.at.owner.call("promotion.roll_back", undo);
    expect(await phone.asks("yes")).toContain(say("undo_over", "en", shortOf(ONE)));
  });

  it("works with the switches of the owner off", async () => {
    const { phone } = await inUse();
    const off = { evolution_enabled: false, growth_enabled: false };
    await phone.shop.at.owner.call("guards.set_killswitch", off);
    await phone.asks(`rollback ${ONE}`);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", shortOf(ONE)));
  });
});
