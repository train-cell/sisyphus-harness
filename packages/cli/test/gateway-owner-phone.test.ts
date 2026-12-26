/**
 * The whole way of a change of the harness from the owner's phone (plan §13 function 3, D67; R3): the real `gateway` process, the played channel,
 * the real kernel and a real change. The card, the lines, a yes, a no with its reason, taking the change back in two steps, an old card, a card of
 * a version that has changed, no paired device, a device whose mark was taken back, and a real SIGKILL between the kernel's decision and the reply.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { shortChange } from "../src/history/changes.ts";
import { SETTING, settingOf } from "./support/changes.ts";
import { OwnerPhone } from "./support/owner-phone.ts";

// The gateway, the kernel and the change are real; a whole case starts a kernel and a process, which takes its time.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

const ROOT = resolve(import.meta.dirname, "../../..");
const HELD = resolve(import.meta.dirname, "support/held-gateway.ts");
const ONE = "cand-one";
const WAIT = { timeout: 60_000 };

/** A phone of the owner with one change that waits. The device is paired unless the case says no. */
async function waitingChange({ paired = true } = {}) {
  const phone = await OwnerPhone.open();
  const device = paired ? await phone.pairs() : "";
  await phone.waits(ONE, SETTING, settingOf(0.6, 900));
  return { phone, device };
}

describe("a change of the harness, from the owner's phone to the kernel and back", () => {
  it("the card, the lines, the yes, the step of the engine after it, and the change taken back in two steps", async () => {
    const { phone } = await waitingChange();
    const gateway = await phone.gateway();
    expect(gateway.first).toMatchObject({ channels: ["whatsapp"] });
    const card = await phone.card();
    expect(card.code).toBe((await phone.questions())[0]?.short_code);
    const lines = await phone.asks(`diff ${card.id}`);
    expect(lines).toContain("compaction.json");
    expect(lines).toMatch(/\+\s*"trigger_ratio": 0\.6/u);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.asks(`approve ${card.id} ${card.code}`)).toContain(
      say("change_approved", "en", { id: card.id }),
    );
    expect(await phone.status(ONE)).toBe("approved");
    // The engine tries a change where the owner has worked, so there is one conversation.
    await phone.changes.conversation();
    // The engine goes on with it as after a yes at the computer: this is the pass that the calendar starts, on the same kernel.
    const python = join(ROOT, ".venv/bin/python");
    const pass = ["-m", "harness_evolve", "rollout", "--app-home", phone.shop.at.home];
    const steps = JSON.parse(execFileSync(python, pass, { cwd: ROOT, encoding: "utf8" })) as {
      readonly candidate_id: string;
      readonly before: string;
      readonly status: string;
      readonly held: string | null;
    }[];
    expect(steps).toEqual([
      expect.objectContaining({ candidate_id: ONE, before: "approved", status: "shadow" }),
    ]);
    const asked = await phone.asks(`rollback ${card.id}`);
    expect(asked).toContain(`[${shortChange(ONE)}]`);
    expect(asked).toContain(say("undo_say_yes", "en"));
    expect(await phone.status(ONE)).toBe("shadow");
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", { id: shortChange(ONE) }));
    expect(await phone.status(ONE)).toBe("rolled_back");
    await gateway.stop();
  });

  it("a no with its reason", async () => {
    const { phone } = await waitingChange();
    await phone.gateway();
    const card = await phone.card();
    expect(await phone.asks(`απέρριψε ${card.id}`)).toContain(
      say("change_reason_needed", "el", { id: card.id }),
    );
    expect(await phone.asks(`απέρριψε ${card.id} δεν μου κάνει`)).toContain(
      say("change_rejected", "el", { id: card.id }),
    );
    expect(await phone.changes.story(ONE)).toMatchObject({
      status: "rejected",
      reason: "δεν μου κάνει",
    });
  });

  it("an old card, whose question has ended: it names the new card, and the code of the new one counts", async () => {
    const { phone } = await waitingChange();
    await phone.gateway();
    const old = await phone.card();
    // A second device of the owner that may decide ends the question, because a question names everybody who may answer it.
    const { owner, system } = phone.shop.at;
    const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: true });
    await system.call("trust.device_pair", { invitation: invitation?.code ?? "", name: "Tablet" });
    await system.call("promotion.ask_owner", { candidate_id: ONE });
    const next = await phone.card(2);
    expect(await phone.saysYes(old)).toContain(
      say("change_old_card", "en", { id: old.id, newer: next.id }),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
    expect(await phone.saysYes(next)).toContain(say("change_approved", "en", { id: next.id }));
    expect(await phone.status(ONE)).toBe("approved");
  });

  it("a card of a version that has changed since: nothing is decided with its code", async () => {
    const { phone } = await waitingChange();
    await phone.gateway();
    const card = await phone.card();
    await phone.asks(`diff ${card.id}`);
    phone.changes.damage(
      ONE,
      `UPDATE evolution_candidates SET candidate_sha256 = '${"b".repeat(64)}' WHERE candidate_id = ?`,
    );
    expect(await phone.asks(`approve ${card.id} ${card.code}`)).toContain(
      say("change_changed", "en", { id: card.id }),
    );
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("without a paired device: the card has no code and names the command for the computer, as before", async () => {
    const { phone } = await waitingChange({ paired: false });
    await phone.gateway();
    const card = await phone.card();
    const command = `${BRAND.command} evolve approve ${ONE}`;
    expect(card.code).toBeUndefined();
    expect(card.text).toContain(say("change_at_computer_card", "en", { id: card.id, command }));
    expect(await phone.asks(`approve ${card.id} ABCD-2345`)).toContain(
      say("change_at_computer", "en", { id: card.id, command }),
    );
    expect(await phone.asks(`rollback ${card.id}`)).toContain(`${BRAND.command} undo CHANGE`);
    expect(await phone.questions()).toEqual([]);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  it("a device whose mark the owner has taken back: neither a yes nor a no nor a rollback counts from here", async () => {
    const { phone, device } = await waitingChange();
    await phone.gateway();
    const card = await phone.card();
    await phone.asks(`diff ${card.id}`);
    await phone.shop.at.owner.call("trust.device_pair", {
      device_id: device,
      acts_for_owner: false,
    });
    for (const verb of ["approve", "reject"] as const) {
      const command = `${BRAND.command} evolve ${verb} ${ONE}`;
      const words = verb === "approve" ? card.code : "not this way";
      expect(await phone.asks(`${verb} ${card.id} ${words}`), verb).toContain(
        say("change_no_right", "en", { id: card.id, command }),
      );
    }
    expect(await phone.asks(`rollback ${card.id}`)).toContain(`${BRAND.command} undo CHANGE`);
    expect(await phone.status(ONE)).toBe("awaiting_approval");
  });

  const stops: readonly {
    readonly what: string;
    readonly key: "change_approved" | "change_rejected";
    readonly words: (card: { id: string; code: string | undefined }) => string;
    readonly status: string;
  }[] = [
    {
      what: "a yes",
      key: "change_approved",
      words: ({ id, code }) => `approve ${id} ${code}`,
      status: "approved",
    },
    {
      what: "a no",
      key: "change_rejected",
      words: ({ id }) => `reject ${id} the wording is wrong`,
      status: "rejected",
    },
  ];
  it.each(stops)(
    "a kill between the kernel's decision and the reply, after $what: the owner hears once that it was taken",
    async ({ key, words, status }) => {
      const { phone } = await waitingChange();
      const mark = join(phone.shop.at.home, "held");
      const told = (id: string) => say(key, "en", { id });
      // The card gets the first number of a new book.
      const first = await phone.gateway({ GW_HOLD_WORDS: told("SIS-1"), GW_HOLD_MARK: mark }, HELD);
      const card = await phone.card();
      expect(card.id).toBe("SIS-1");
      await phone.asks(`diff ${card.id}`);
      const answer = phone.message(words(card));
      phone.channel.push(answer);
      await expect.poll(() => existsSync(mark), WAIT).toBe(true);
      // The kernel has decided, and nobody has heard it.
      expect(await phone.status(ONE)).toBe(status);
      expect(phone.repliesTo(answer)).toEqual([]);
      await first.kill();
      const second = await phone.gateway();
      await expect.poll(() => phone.repliesTo(answer).length, WAIT).toBe(1);
      expect(phone.repliesTo(answer)[0]).toContain(told(card.id));
      // Said again in a message of its own, it is too late: the change is decided.
      expect(await phone.asks(words(card))).toContain(say("change_closed", "en", { id: card.id }));
      expect(phone.repliesTo(answer)).toHaveLength(1);
      expect(await phone.status(ONE)).toBe(status);
      await second.stop();
    },
  );

  it("a kill between the kernel's rollback and the reply: the yes is told once as done", async () => {
    const { phone } = await waitingChange();
    await phone.changes.yes(ONE);
    const done = say("undo_done", "en", { id: shortChange(ONE) });
    const mark = join(phone.shop.at.home, "held");
    const first = await phone.gateway({ GW_HOLD_WORDS: done, GW_HOLD_MARK: mark }, HELD);
    expect(await phone.asks(`rollback ${ONE}`)).toContain(say("undo_say_yes", "en"));
    const yes = phone.message("yes");
    phone.channel.push(yes);
    await expect.poll(() => existsSync(mark), WAIT).toBe(true);
    expect(await phone.status(ONE)).toBe("rolled_back");
    await first.kill();
    const second = await phone.gateway();
    await expect.poll(() => phone.repliesTo(yes).length, WAIT).toBe(1);
    expect(phone.repliesTo(yes)[0]).toContain(done);
    await second.stop();
  });

  it("a kill before the kernel has heard the yes to a rollback: what came into use since does not go back without a word", async () => {
    const [TWO, THREE] = ["cand-two", "cand-three"];
    const phone = await OwnerPhone.open();
    await phone.pairs();
    await phone.changes.tried(ONE, SETTING, settingOf(0.6, 900));
    await phone.changes.tried(TWO, SETTING, settingOf(0.5, 800));
    const mark = join(phone.shop.at.home, "held");
    const held = { GW_HOLD_WORDS: "promotion.roll_back", GW_HOLD_MARK: mark };
    const first = await phone.gateway(held, HELD);
    expect(await phone.asks(`rollback ${ONE}`)).toContain(`- [${shortChange(TWO)}] `);
    const yes = phone.message("yes");
    phone.channel.push(yes);
    await expect.poll(() => existsSync(mark), WAIT).toBe(true);
    await first.kill();
    await phone.changes.tried(THREE, SETTING, settingOf(0.7, 700));
    const second = await phone.gateway();
    await expect.poll(() => phone.repliesTo(yes).length, WAIT).toBe(1);
    expect(phone.repliesTo(yes)[0]).toContain(say("undo_again", "en"));
    expect(phone.repliesTo(yes)[0]).toContain(`- [${shortChange(THREE)}] `);
    const states = () => Promise.all([ONE, TWO, THREE].map((id) => phone.status(id)));
    expect(await states()).toEqual(["promoted", "promoted", "promoted"]);
    expect(await phone.asks("yes")).toContain(say("undo_done", "en", { id: shortChange(ONE) }));
    expect(await states()).toEqual(["rolled_back", "rolled_back", "rolled_back"]);
    await second.stop();
  });
});
