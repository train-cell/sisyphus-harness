/**
 * The changes of the harness that the phone does not decide, or not all of (plan §13 function 3, D67; R3): a change of the core, one that asks for a
 * new right, one whose lines cannot all be shown in a chat, and one with a damaged record. The owner hears what to type at the computer. The channel
 * runs here, on a real kernel with real changes.
 */
import { BRAND } from "@harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { HOOK_PLACE, placeOf, RULE, ruleOf, SETTING, settingOf } from "./support/changes.ts";
import { OwnerPhone } from "./support/owner-phone.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const ONE = "cand-one";
const TWO = "cand-two";
const SMALL = settingOf(0.6, 900);

describe("a change that only the computer decides", () => {
  it("one of the core is merged there: its card has no code, and the phone can only say no", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, RULE, ruleOf("a line of the core"), placeOf(RULE, "ring_1"));
    await phone.starts();
    const card = await phone.card();
    expect(card.code).toBeUndefined();
    expect(card.text).toContain("The owner merges this change at the computer");
    expect(card.text).toContain(say("change_no_here", "el", { id: card.id }));
    expect(await phone.questions()).toEqual([]);
    expect(await phone.asks(`approve ${card.id} 2222-2222`)).toContain(
      say("change_owner_merges_reply", "en", { id: card.id }),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    await phone.asks("/status");
    expect(phone.cards()).toHaveLength(1);
    expect(await phone.asks(`reject ${card.id} not this way`)).toContain("Refused: ");
    expect(await phone.status(ONE)).toBe("rejected");
  });

  it("one that asks for a new right gets its yes there, and a no here", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    const skill =
      "---\nname: look\ndescription: Looks first.\nallowed-tools: bash\n---\nLook first.\n";
    await phone.waits(ONE, "skill.look", { "SKILL.md": skill });
    await phone.starts();
    const card = await phone.card();
    const command = `${BRAND.command} evolve approve ${ONE}`;
    expect(card.code).toBeUndefined();
    expect(card.text).toContain(say("change_rights_card", "en", { id: card.id, command }));
    expect(await phone.asks(`approve ${card.id} 2222-2222`)).toContain(
      say("change_rights", "en", { id: card.id, command }),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.asks(`reject ${card.id} no rights`)).toContain("Refused: ");
    expect(await phone.status(ONE)).toBe("rejected");
  });

  const hidden: readonly { readonly what: string; readonly line: string }[] = [
    { what: "a sign that turns the text around", line: "a \u202eline" },
    { what: "a sign without a width", line: "a li\u200bne" },
    { what: "a blank that is no space", line: "a\u00a0line" },
    { what: "a sign that looks like a blank", line: "a\u2800line" },
    { what: "a sign for pictures behind a letter", line: "a\ufe0f line" },
    { what: "the end of the block of the lines", line: "a ```line" },
  ];
  it.each(hidden)("one whose lines have $what is not shown here", async ({ line }) => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, RULE, ruleOf(line));
    await phone.starts();
    const card = await phone.card();
    const said = await phone.asks(`approve ${card.id} ${card.code}`);
    expect(said).toContain(say("why_hidden", "en"));
    expect(said).toContain(`${BRAND.command} evolve approve ${ONE}`);
    expect(await phone.asks(`approve ${card.id} ${card.code}`)).not.toContain("Approved");
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("one with too many lines, and one with a file that becomes a program, are not shown here", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, RULE, ruleOf(...Array.from({ length: 60 }, (_, n) => `Κανόνας ${n}`)));
    const hook = { "hooks.json": '{"hooks": []}', "look.sh": "echo look\n" };
    await phone.waits(TWO, "hook.look", hook, { ...HOOK_PLACE, executable: ["look.sh"] });
    await phone.starts();
    const seen: Record<string, string> = {};
    for (const place of [1, 2]) {
      const card = await phone.card(place);
      const said = await phone.asks(`diff ${card.id}`);
      seen[card.text.includes("Ring 2B") ? TWO : ONE] = said;
    }
    expect(seen[ONE]).toContain(say("why_too_big", "en"));
    expect(seen[TWO]).toContain(say("why_program", "en"));
  });

  it("one in whose lines the kernel finds a stored secret is not shown here", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    const secret = "a-word-that-only-the-owner-knows";
    await phone.shop.at.owner.call("trust.secret_set", { name: "test.key", value: secret });
    await phone.waits(ONE, RULE, ruleOf(`always say ${secret}`));
    await phone.starts();
    const card = await phone.card();
    const said = await phone.asks(`approve ${card.id} ${card.code}`);
    expect(said).toContain(say("why_secret", "en"));
    expect(said).not.toContain(secret);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });
});

describe("a change with a damaged record", () => {
  it("holds no other change back from its card, and its own card goes to the computer", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    await phone.waits(TWO, RULE, ruleOf("Γράψε σύντομα."));
    phone.changes.damage(
      ONE,
      "UPDATE gate_decisions SET decision_json = '{' WHERE candidate_id = ?",
    );
    await phone.starts();
    await phone.card(2);
    const codeOf = (kind: string) => phone.cards().find(({ text }) => text.includes(kind))?.code;
    expect(codeOf("lines for the model")).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(codeOf("setting for a model")).toBeUndefined();
    const command = `${BRAND.command} evolve approve ${ONE}`;
    expect(phone.cards().some(({ text }) => text.includes(command))).toBe(true);
  });

  it("is not taken for one that is over when its record is damaged after the card", async () => {
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.waits(ONE, SETTING, SMALL);
    await phone.starts();
    const card = await phone.card();
    phone.changes.damage(
      ONE,
      "UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = ?",
    );
    const command = `${BRAND.command} evolve show ${ONE}`;
    for (const words of [`diff ${card.id}`, `approve ${card.id} ${card.code}`])
      expect(await phone.asks(words), words).toContain(
        say("change_damaged", "en", { id: card.id, command }),
      );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });
});
