/**
 * The owner decides a change of the harness from WhatsApp (plan §13 function 3, Appendix B, D67; R3). The channel runs here, on a real kernel
 * with real changes. Each case says what the owner hears, and what the kernel has afterwards.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { say, type WordKey } from "../../gateways/src/whatsapp/words.ts";
import { SETTING, settingOf } from "./support/changes.ts";
import { CORE_ANSWER, OTHER_ID, OWNER, OwnerPhone } from "./support/owner-phone.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const ONE = "cand-one";
const SMALL = settingOf(0.6, 900);

/** A phone that answers for the owner, with one small change that waits, and the channel that shows its card. */
async function withCard(perMinute?: number) {
  const phone = await OwnerPhone.open();
  const device = await phone.pairs();
  await phone.waits(ONE, SETTING, SMALL);
  await phone.starts(undefined, perMinute);
  return { phone, device, card: await phone.card() };
}

/** The question names every device that acts for the owner. With one more there is a new question, and the one before is over. */
async function endsQuestion(phone: OwnerPhone): Promise<void> {
  const { owner, system } = phone.shop.at;
  const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: true });
  await system.call("trust.device_pair", { invitation: invitation?.code ?? "", name: "Tablet" });
  await system.call("promotion.ask_owner", { candidate_id: ONE });
}

/** The owner had another number when the cards so far went out. The channel does not run. */
function hadAnotherNumber(phone: OwnerPhone): void {
  const book = join(phone.shop.at.home, "gateways", "whatsapp", "cards.json");
  writeFileSync(book, readFileSync(book, "utf8").replaceAll(OWNER, "15555550103"));
}

const answersOf = async (phone: OwnerPhone, card: { id: string; code: string | undefined }) => ({
  yes: await phone.saysYes({ ...card, text: "" }),
  status: await phone.status(ONE),
});

describe("the card of a change, when a device of the owner answers here", () => {
  it("has the code of the kernel's own question, and the question gets no second card", async () => {
    const { phone, device, card } = await withCard();
    const [question, second] = await phone.questions();
    expect(second).toBeUndefined();
    expect(card.code).toBe(question?.short_code);
    expect(question).toMatchObject({ owner_devices: [device] });
    for (const language of ["en", "el"] as const)
      expect(card.text).toContain(
        say("change_answer_card", language, { id: card.id, code: card.code ?? "" }),
      );
    // The card tells nothing of the program, and nobody is sent to the computer.
    expect(card.text).not.toMatch(/[a-z]_[a-z0-9]|evolve/);
    await phone.asks("/status");
    await phone.asks("/status");
    expect(phone.channel.arrived().filter(({ text }) => text.includes("SIS-"))).toHaveLength(1);
  });

  it("a question that was open before the channel looked has the card of its change, and no other one", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    // As after a stop between the question and its card, or when another program has asked.
    await phone.shop.at.system.call("promotion.ask_owner", { candidate_id: ONE });
    await phone.starts();
    const { code } = await phone.card();
    expect(code).toBe((await phone.questions())[0]?.short_code);
    await phone.asks("/status");
    await phone.asks("/status");
    expect(phone.channel.arrived().filter(({ text }) => text.includes("SIS-"))).toHaveLength(1);
  });

  it("a question for another phone of the owner gives no code here: this account is not paired", async () => {
    const phone = await OwnerPhone.open();
    const { owner, system } = phone.shop.at;
    const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: true });
    await system.call("trust.device_pair", { invitation: invitation?.code ?? "", name: "Tablet" });
    await phone.waits(ONE, SETTING, SMALL);
    await system.call("promotion.ask_owner", { candidate_id: ONE });
    const [question] = await phone.questions();
    await phone.starts();
    await phone.card();
    await phone.asks("/status");
    await phone.asks("/status");
    const said = phone.channel.arrived().filter(({ text }) => text.includes("SIS-"));
    expect(said).toHaveLength(1);
    expect(said[0]?.text).toContain(`${BRAND.command} evolve approve ${ONE}`);
    expect(said[0]?.text).not.toContain(question?.short_code);
  });

  it("a restart sends no second card, and the code still counts", async () => {
    const { phone, card } = await withCard();
    await phone.stops();
    await phone.starts();
    await phone.asks("/status");
    expect(phone.cards()).toHaveLength(1);
    expect(await answersOf(phone, card)).toEqual({
      yes: expect.stringContaining(say("change_approved", "en", { id: card.id })),
      status: "approved",
    });
  });

  it("a question that has ended gives a new card with a new code, and the old card says so", async () => {
    const { phone, card } = await withCard();
    await endsQuestion(phone);
    const next = await phone.card(2);
    expect(next.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(next.code).not.toBe(card.code);
    expect(next.text).toContain(say("change_new_card", "en", { old: card.id }));
    expect(next.text).toContain(say("change_new_card", "el", { old: card.id }));
    const old = await phone.saysYes(card);
    expect(old).toContain(say("change_old_card", "en", { id: card.id, newer: next.id }));
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    // The lines of this version have come to this chat already, so the new card needs only its code.
    expect(await phone.asks(`approve ${next.id} ${next.code}`)).toContain(
      say("change_approved", "en", { id: next.id }),
    );
    expect(await phone.status(ONE)).toBe("approved");
  });

  it("a change that waited before the owner paired the device gets a card with a code, once", async () => {
    const phone = await OwnerPhone.open();
    await phone.waits(ONE, SETTING, SMALL);
    await phone.starts();
    const first = await phone.card();
    expect(first.code).toBeUndefined();
    expect(first.text).toContain(`${BRAND.command} evolve approve ${ONE}`);
    expect(await phone.questions()).toEqual([]);
    await phone.pairs();
    const next = await phone.card(2);
    expect(next.code).toBe((await phone.questions())[0]?.short_code);
    await phone.asks("/status");
    await phone.asks("/status");
    expect(phone.cards()).toHaveLength(2);
  });
});

describe("a yes of the owner", () => {
  it("counts only after all lines have come: the first one gets them, and the same words after them are the yes", async () => {
    const { phone, card } = await withCard();
    const first = await phone.asks(`approve ${card.id} ${card.code}`);
    expect(first).toContain(say("change_lines_first", "en"));
    expect(first).toMatch(/\+\s*"trigger_ratio": 0\.6/u);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    const second = await phone.asks(`approve ${card.id} ${card.code}`);
    expect(second).toContain(say("change_approved", "en", { id: card.id }));
    expect(await phone.status(ONE)).toBe("approved");
    // The kernel knows which device it was.
    expect(await phone.questions()).toEqual([]);
  });

  it("does not count while the lines are on their way", async () => {
    const { phone, card } = await withCard();
    phone.channel.script(["late"]);
    const [lines, yes] = [
      phone.message(`diff ${card.id}`),
      phone.message(`approve ${card.id} ${card.code}`),
    ];
    phone.channel.push(lines);
    phone.channel.push(yes);
    // The second message is done when its reply waits behind the first one.
    await expect
      .poll(async () => {
        const target = "gateway/whatsapp";
        const rows = await phone.shop.at.system.call("ledger.outbox_pending", {
          target,
          limit: 50,
        });
        return JSON.stringify(rows).includes(say("change_lines_first", "en"));
      })
      .toBe(true);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    await expect.poll(() => phone.channel.arriveLate(), { timeout: 60_000 }).toBe(1);
    await expect.poll(() => phone.repliesTo(yes).length, { timeout: 60_000 }).toBe(1);
    expect(await phone.asks(`approve ${card.id} ${card.code}`)).toContain("Approved: ");
    expect(await phone.status(ONE)).toBe("approved");
  });

  it("does not count when it was there before the lines, also when it is read after them", async () => {
    const { phone, card } = await withCard(1);
    const yes = `approve ${card.id} ${card.code}`;
    expect(await phone.sendsAtOnce(`diff ${card.id}`, yes)).toContain(
      say("change_lines_first", "en"),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.asks(yes)).toContain(say("change_approved", "en", { id: card.id }));
    expect(await phone.status(ONE)).toBe("approved");
  });

  it("does not count when the phone had sent it before the lines came, while nobody listened here", async () => {
    const { phone, card } = await withCard();
    const early = phone.message(`approve ${card.id} ${card.code}`);
    phone.clock.advance(5 * 60_000);
    await phone.asks(`diff ${card.id}`);
    expect(await phone.sends(early)).toContain(say("change_lines_first", "en"));
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("the message that got the lines is no yes to them, also when it is handled again and the clock was set back", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    const decisions = await phone.decisions();
    const [{ short_code: code } = { short_code: "" }] = await phone.questions();
    const yes = phone.read(phone.message(`approve SIS-1 ${code}`));
    const keptMs = phone.clock.now().getTime() + 1_000;
    const handled = () =>
      decisions.answer(yes, keptMs, { kind: "approve", id: "SIS-1", code }, "en");
    const lines = await handled();
    if (typeof lines === "string") throw new Error(lines);
    expect(lines.text).toContain(say("change_lines_first", "en"));
    decisions.arrived(`${lines.key}/1`);
    // From here on only the lines themselves say that this message got them: by its time it came in after them.
    phone.clock.advance(2_000);
    expect(await handled()).toEqual(lines);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("a yes that was there before the lines is none to them, also when the clock was set back in between", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    const decisions = await phone.decisions();
    const [{ short_code: code } = { short_code: "" }] = await phone.questions();
    const ask = phone.read(phone.message("diff SIS-1"));
    const yes = phone.read(phone.message(`approve SIS-1 ${code}`));
    const keptMs = phone.clock.now().getTime();
    const lines = await decisions.answer(ask, keptMs, { kind: "diff", id: "SIS-1" }, "en");
    if (typeof lines === "string") throw new Error(lines);
    phone.clock.advance(-30_000);
    decisions.arrived(`${lines.key}/1`);
    const command = { kind: "approve", id: "SIS-1", code } as const;
    expect(await decisions.answer(yes, keptMs, command, "en")).toMatchObject({
      text: expect.stringContaining(say("change_lines_first", "en")),
    });
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("a wrong code, no code, more words, a quote, a forwarded text, an edit and an old message change nothing", async () => {
    const { phone, card } = await withCard();
    await phone.asks(`diff ${card.id}`);
    const right = `approve ${card.id} ${card.code}`;
    const { id } = card;
    const wrong = card.code === "2222-2222" ? "3333-3333" : "2222-2222";
    // The second one is no code by its form, and the third has Greek letters that only look like others.
    for (const code of [wrong, "ABCD-12", "ΑΒΕΗ-ΚΜΝΟ"])
      expect(await phone.asks(`approve ${id} ${code}`), code).toContain(
        say("change_code_wrong", code.startsWith("Α") ? "el" : "en", { id }),
      );
    expect(await phone.asks(`approve ${id}`)).toContain(say("refused_code", "en"));
    expect(await phone.asks(`${right} but only tonight`)).toContain(
      say("refused_more_words", "en", { id }),
    );
    expect(await phone.asks(right, { reply_to: "WA-1" })).toContain(say("refused_quote", "en"));
    const early = { received_at: "2026-12-25T06:50:00Z" };
    expect(await phone.asks(right, early)).toContain(say("refused_before_card", "en"));
    // Neither of these is a command here: the core answers them.
    expect(await phone.asks(right, { forwarded: true })).not.toContain("Approved");
    expect(await phone.asks(right, { kind: "edited" })).not.toContain("Approved");
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    // Somebody else gets no answer at all, and the owner in another chat gets no line of the change.
    phone.channel.push(phone.message(right, { sender_id: OTHER_ID, chat_id: OTHER_ID }));
    expect(await phone.asks(right, { chat_id: OTHER_ID })).toContain(say("refused_foreign", "en"));
    expect(await phone.asks(`diff ${id}`, { chat_id: OTHER_ID })).not.toContain("trigger_ratio");
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("five wrong codes stop every code from here for a while, also the right one", async () => {
    const { phone, card } = await withCard();
    await phone.asks(`diff ${card.id}`);
    for (const last of [2, 3, 4, 5, 6]) await phone.asks(`approve ${card.id} 2222-222${last}`);
    expect(await phone.asks(`approve ${card.id} ${card.code}`)).toContain(
      say("refused_too_many_codes", "en"),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("is told in Greek when it was said in Greek", async () => {
    const { phone, card } = await withCard();
    const lines = await phone.asks(`ενέκρινε ${card.id} ${card.code}`);
    expect(lines).toContain(say("change_lines_first", "el"));
    expect(await phone.asks(`ενέκρινε ${card.id} ${card.code}`)).toContain(
      say("change_approved", "el", { id: card.id }),
    );
  });

  it("the answer to a change that somebody has decided at the computer meanwhile is that it is decided", async () => {
    const { phone, card } = await withCard();
    await phone.changes.yes(ONE);
    expect(await phone.saysYes(card)).toContain(say("change_closed", "en", { id: card.id }));
    expect(await phone.status(ONE)).toBe("approved");
  });
});

/** What moves between the card and the yes, and what the owner hears then. */
interface Move {
  readonly what: string;
  readonly move: (phone: OwnerPhone, device: string) => Promise<unknown>;
  readonly key: WordKey;
  /** What the kernel has said about it, for the log. Nothing when it was not asked. */
  readonly code?: string;
}

describe("a yes of the owner, when something has moved since the card", () => {
  const cases: readonly Move[] = [
    {
      what: "the version of the change",
      move: async ({ changes }) =>
        changes.damage(
          ONE,
          `UPDATE evolution_candidates SET candidate_sha256 = '${"b".repeat(64)}' WHERE candidate_id = ?`,
        ),
      key: "change_changed",
    },
    {
      what: "a word of the gate that somebody wrote",
      move: async ({ changes }) =>
        changes.damage(
          ONE,
          `UPDATE gate_decisions SET decision_json = replace(decision_json, 'για τη σύγκριση', 'για την τύχη') WHERE candidate_id = ?`,
        ),
      key: "change_damaged",
      code: "ERR_LEDGER_CORRUPT",
    },
    {
      what: "the switch of the owner",
      move: ({ shop }) =>
        shop.at.owner.call("guards.set_killswitch", {
          evolution_enabled: false,
          growth_enabled: false,
        }),
      key: "change_switched_off",
      code: "ERR_GROWTH_OFF",
    },
    {
      what: "the mark of the device, taken back",
      move: ({ shop }, device_id) =>
        shop.at.owner.call("trust.device_pair", { device_id, acts_for_owner: false }),
      key: "change_no_right",
      code: "ERR_DENIED",
    },
    {
      what: "the device, which is removed",
      move: ({ shop }, device_id) => shop.at.owner.call("trust.device_revoke", { device_id }),
      key: "change_at_computer",
    },
  ];
  it.each(cases)(
    "$what: nothing is approved, and the owner hears why",
    async ({ move, key, code }) => {
      const { phone, device, card } = await withCard();
      await phone.asks(`diff ${card.id}`);
      await move(phone, device);
      const said = await phone.asks(`approve ${card.id} ${card.code}`);
      if (code !== undefined) expect(phone.noted.join(" · ")).toContain(`answer_failed ${code}`);
      const command = `${BRAND.command} evolve approve ${ONE}`;
      expect(said).toContain(say(key, "en", { id: card.id, command }));
      expect(said).not.toMatch(/ERR_/);
      const yes = await phone.shop.at.system.call("promotion.rollout", { candidate_id: ONE });
      expect(yes.status).toBe("awaiting_approval");
    },
  );

  it("another version of the part is in use now: the yes does not count, and the change has a card for the computer", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried("cand-before", SETTING, settingOf(0.7, 800));
    await phone.waits(ONE, SETTING, SMALL);
    await phone.starts();
    const card = await phone.card();
    await phone.asks(`diff ${card.id}`);
    // While a change of a part waits, the kernel lets no other one of it begin, so only a hand on the disk does this.
    const pointer = join(phone.shop.at.home, "store", "artifacts", SETTING, "current");
    expect(readFileSync(pointer, "utf8")).toMatch(/^[0-9a-f]{64}\n$/);
    writeFileSync(pointer, `${"b".repeat(64)}\n`);
    const said = await phone.asks(`approve ${card.id} ${card.code}`);
    const command = `${BRAND.command} evolve approve ${ONE}`;
    expect(said).toContain(say("change_too_old", "en", { id: card.id, command }));
    const next = await phone.card(2);
    expect(next.code).toBeUndefined();
    expect(next.text).toContain(say("change_refused_card", "el", { id: next.id, command }));
    await phone.asks("/status");
    await phone.asks("/status");
    expect(phone.cards()).toHaveLength(2);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });
});

describe("a no of the owner", () => {
  it("needs a reason, and ends the change with it", async () => {
    const { phone, card } = await withCard();
    expect(await phone.asks(`reject ${card.id}`)).toContain(
      say("change_reason_needed", "en", { id: card.id }),
    );
    // One that says nothing, and one that is longer than the record takes.
    for (const reason of ["…", "too long ".repeat(200)])
      expect(await phone.asks(`reject ${card.id} ${reason}`)).toContain(
        say("change_reason_refused", "en", { id: card.id }),
      );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.asks(`reject ${card.id} the wording is wrong`)).toContain(
      say("change_rejected", "en", { id: card.id }),
    );
    expect(await phone.changes.story(ONE)).toMatchObject({
      status: "rejected",
      reason: "the wording is wrong",
    });
    expect(await phone.questions()).toEqual([]);
    expect(await phone.asks(`reject ${card.id} once more`)).toContain(
      say("change_closed", "en", { id: card.id }),
    );
  });

  it("works with the switches of the owner off", async () => {
    const { phone, card } = await withCard();
    const off = { evolution_enabled: false, growth_enabled: false };
    await phone.shop.at.owner.call("guards.set_killswitch", off);
    expect(await phone.asks(`απέρριψε ${card.id} δεν το θέλω`)).toContain(
      say("change_rejected", "el", { id: card.id }),
    );
    expect(await phone.status(ONE)).toBe("rejected");
  });
});

describe("somebody decides at the computer in the moment between the look and the answer", () => {
  it("a no of the phone changes nothing any more, and the owner hears that the change is decided", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    let isFirst = true;
    await phone.starts(async () => {
      if (isFirst) await phone.changes.yes(ONE);
      isFirst = false;
    });
    const card = await phone.card();
    expect(await phone.asks(`reject ${card.id} not this way`)).toContain(
      say("change_closed", "en", { id: card.id }),
    );
    expect(phone.noted).toContain("answer_failed ERR_INVALID_TRANSITION");
    expect(await phone.status(ONE)).toBe("approved");
  });

  it("a yes of the phone for a version that is another one now changes nothing: the kernel compares it itself", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    let looks = 0;
    await phone.starts(async () => {
      looks += 1;
      // The first look is the one of `diff`.
      if (looks === 2)
        phone.changes.damage(
          ONE,
          `UPDATE evolution_candidates SET candidate_sha256 = '${"b".repeat(64)}' WHERE candidate_id = ?`,
        );
    });
    const card = await phone.card();
    expect(await phone.saysYes(card)).toContain(say("change_question_over", "en", { id: card.id }));
    expect(phone.noted).toContain("answer_failed ERR_APPROVAL_DRIFT");
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("the lines of a version that is another one now do not come as the lines of the card", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried("cand-before", SETTING, settingOf(0.7, 800));
    const pointer = join(phone.shop.at.home, "store", "artifacts", SETTING, "current");
    const before = readFileSync(pointer, "utf8").trim();
    await phone.waits(ONE, SETTING, SMALL);
    let isFirst = true;
    await phone.starts(async () => {
      if (isFirst)
        phone.changes.damage(
          ONE,
          `UPDATE evolution_candidates SET candidate_sha256 = '${before}' WHERE candidate_id = ?`,
        );
      isFirst = false;
    });
    const card = await phone.card();
    expect(await phone.asks(`diff ${card.id}`)).toContain(
      say("change_changed", "en", { id: card.id }),
    );
  });

  it("a yes of the phone hears that the question is over", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    let looks = 0;
    await phone.starts(async () => {
      looks += 1;
      // The first look is the one of `diff`.
      if (looks === 2) await phone.changes.reject(ONE);
    });
    const card = await phone.card();
    expect(await phone.saysYes(card)).toContain(say("change_question_over", "en", { id: card.id }));
    expect(await phone.changes.story(ONE)).toMatchObject({
      status: "rejected",
      reason: "NOT_WANTED",
    });
  });
});

describe("the book of the cards", () => {
  it("a card that went to another chat is answered from that chat only", async () => {
    const { phone, card } = await withCard();
    await phone.stops();
    hadAnotherNumber(phone);
    await phone.starts();
    const { id, code } = card;
    for (const words of [
      `diff ${id}`,
      `approve ${id} ${code}`,
      `reject ${id} no`,
      `rollback ${id}`,
    ])
      expect(await phone.asks(words), words).toContain(say("refused_foreign", "en"));
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("lines that came to another chat are not lines of this one", async () => {
    const { phone, card } = await withCard();
    await phone.asks(`diff ${card.id}`);
    await phone.stops();
    hadAnotherNumber(phone);
    await endsQuestion(phone);
    await phone.starts();
    const next = await phone.card(2);
    const yes = `approve ${next.id} ${next.code}`;
    expect(await phone.asks(yes)).toContain(say("change_lines_first", "en"));
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.asks(yes)).toContain(say("change_approved", "en", { id: next.id }));
  });

  it("a card of the program before this one has no code of the kernel, so it says what to type at the computer", async () => {
    const phone = await OwnerPhone.open();
    await phone.waits(ONE, SETTING, SMALL);
    await phone.starts();
    const card = await phone.card();
    expect(await phone.asks(`approve ${card.id} 2222-2222`)).toContain(
      say("change_at_computer", "en", {
        id: card.id,
        command: `${BRAND.command} evolve approve ${ONE}`,
      }),
    );
    expect(await phone.asks("something else")).toContain(CORE_ANSWER);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });
});
