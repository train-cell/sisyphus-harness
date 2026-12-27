/**
 * A change of the harness and a paired phone at the page (plan §13 function 3, D67). A phone that acts for the owner says yes to one only after
 * this session was given every line of it, and with the code of its question. What cannot be shown whole takes a no there and no yes. A
 * change that asks for new rights never comes to a phone at all.
 */
import { randomUUID } from "node:crypto";
import type { ChangeCard, OpenApprovals, Question } from "@harness/bff/wire";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Phone, typeWords } from "../../../bff/test/support/home.ts";
import { Browser, codeOf, dataOf } from "../../../bff/test/support/web.ts";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
let page: PageInside;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  page = await pageInside(shop);
}, 120_000);
afterAll(async () => {
  await page.close();
  await shop.close();
});

/** A change that the gate has left to the owner. */
async function waiting(id: string, part: string, line: string): Promise<string> {
  const sha256 = await changes.propose(id, part, ruleOf(line));
  await changes.decide(id, "accept");
  await changes.step("promotion.start_shadow", id, "pilot");
  return sha256;
}
const ask = (candidate_id: string) =>
  shop.at.system.call("promotion.ask_owner", { command_id: randomUUID(), candidate_id });
const statusOf = async (id: string) => (await changes.story(id)).status;
const command = () => ({ command_id: randomUUID() });

async function phoneFor(wish: object, at: PageInside = page): Promise<Phone> {
  const { words } = dataOf<{ words: string }>(await at.owner.post("/devices/pair", wish));
  const paired = await typeWords(at.server, at.certificate, words, "phone");
  expect(paired.status, paired.text).toBe(201);
  return new Phone(at.server, at.certificate, paired);
}
const seenBy = async (who: { read<T>(path: string): Promise<T> }) =>
  (await who.read<OpenApprovals>("/approvals")).questions;

it("a phone that was not given the lines of a change says no to it, and its yes goes to the computer", async () => {
  const [mine, plain] = [await phoneFor({ acts_for_owner: true }), await phoneFor({})];
  // The harness belongs to no project, and a session for some projects invites no phone at all.
  const few = await Browser.signIn(page.server, { projects: new Set(["elsewhere"]) });
  const wish = { acts_for_owner: true };
  expect(codeOf(await few.post("/devices/pair", wish))).toBe("ERR_NOT_FOR_PROJECT");
  const sha256 = await waiting("cand-1", RULE, "Γράφε σύντομα");
  const { short_code } = await ask("cand-1");
  const [question, ...others] = await seenBy(mine);
  if (question === undefined) throw new Error("the phone sees no question");
  expect([question.change_id, others]).toEqual(["cand-1", []]);
  // What the phone gets says which change it is, and no word of what would change.
  expect(JSON.stringify(question)).not.toContain("Γράφε σύντομα");
  const seen = () => ({
    ...command(),
    expected_revision: question.decision_revision,
    payload_sha256: question.payload_sha256,
  });
  // A phone that only reads hears of no question, also when it knows its number.
  expect(await seenBy(plain)).toEqual([]);
  for (const word of ["approve", "deny"]) {
    const answer = await plain.ask("POST", `/approvals/${question.approval_id}/${word}`, seen());
    expect([answer.status, codeOf(answer)]).toEqual([409, "ERR_NOT_OPEN"]);
  }
  const yes = await mine.ask("POST", `/approvals/${question.approval_id}/approve`, seen());
  expect([yes.status, codeOf(yes)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
  expect(yes.text).toContain(`approve ${short_code}`);
  expect(await statusOf("cand-1")).toBe("awaiting_approval");
  // The routes of the changes are for the person at this computer.
  for (const [method, path, body] of [
    ["GET", "/evolve/queue", undefined],
    ["GET", "/evolve/candidates/cand-1", undefined],
    ["POST", "/evolve/candidates/cand-1/approve", { ...command(), candidate_sha256: sha256 }],
    ["POST", "/evolve/candidates/cand-1/reject", { ...command(), reason: "x" }],
    ["POST", `/evolve/rollback/${RULE}`, { ...command(), candidate_sha256: sha256, reason: "x" }],
  ] as const)
    expect((await mine.ask(method, path, body)).status, path).toBe(404);
  expect(await statusOf("cand-1")).toBe("awaiting_approval");

  const no = await mine.ask("POST", `/approvals/${question.approval_id}/deny`, seen());
  expect([no.status, dataOf<{ status: string }>(no).status]).toEqual([200, "denied"]);
  expect(await statusOf("cand-1")).toBe("rejected");
}, 120_000);

/** What a phone sends back about the question that it was shown. */
const about = ({ decision_revision, payload_sha256 }: Question) => ({
  ...command(),
  expected_revision: decision_revision,
  payload_sha256,
});

it("a phone reads the card of a change and says yes with the code of its question, and with no other code", async () => {
  const [mine, other, plain] = [
    await phoneFor({ acts_for_owner: true }),
    await phoneFor({ acts_for_owner: true }),
    await phoneFor({}),
  ];
  await waiting("cand-yes", "rule.phone", "Γράφε με παραδείγματα");
  const { short_code } = await ask("cand-yes");
  const [question] = await seenBy(mine);
  if (question === undefined) throw new Error("the phone sees no question");
  const path = `/approvals/${question.approval_id}`;
  // A phone that only reads has no card of a change either.
  expect(codeOf(await plain.ask("GET", `${path}/change`))).toBe("ERR_NOT_OPEN");

  const card = await mine.read<ChangeCard>(`${path}/change`);
  expect(card).toMatchObject({ change_id: "cand-yes", part: "rule.phone", why: null });
  expect(card.lines).toContain("+- Γράφε με παραδείγματα");
  // Nobody has measured these. They are not nought.
  expect([card.trial_cost_usd, card.saving_30d_usd]).toEqual([null, null]);
  expect(JSON.stringify(card)).not.toContain(shop.at.home);

  const yes = (who: Phone, more: object) =>
    who.ask("POST", `${path}/approve`, { ...about(question), ...more });
  const without = await yes(mine, {});
  expect([without.status, codeOf(without)]).toEqual([403, "ERR_DENIED"]);
  const wrong = await yes(mine, { short_code: "ZZZZ-ZZZZ" });
  expect([wrong.status, codeOf(wrong)]).toEqual([403, "ERR_DENIED"]);
  // The lines were given to one phone. Another one has not read them, whatever code it knows.
  const unread = await yes(other, { short_code });
  expect([unread.status, codeOf(unread)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
  expect(await statusOf("cand-yes")).toBe("awaiting_approval");
  const right = await yes(mine, { short_code });
  expect([right.status, dataOf<{ status: string }>(right).status]).toEqual([200, "approved"]);
  expect(await statusOf("cand-yes")).toBe("approved");
}, 120_000);

it("a change with a secret or too many lines names the reason and shows no part of itself, and takes a no alone", async () => {
  const mine = await phoneFor({ acts_for_owner: true });
  const secret = "kept-only-by-the-kernel-6630";
  await shop.at.owner.call("trust.secret_set", { name: "phone-probe", value: secret });
  const many = Array.from({ length: 401 }, (_, at) => `Κανόνας με αριθμό ${at}`);
  for (const [id, lines, why] of [
    ["cand-secret", [`Γράφε το ${secret} στο τέλος`], "secret"],
    ["cand-long", many, "too_big"],
  ] as const) {
    await changes.propose(id, `rule.${id}`, ruleOf(...lines));
    await changes.decide(id, "accept");
    await changes.step("promotion.start_shadow", id, "pilot");
    const { short_code } = await ask(id);
    const [question] = await seenBy(mine);
    if (question === undefined) throw new Error("the phone sees no question");
    const path = `/approvals/${question.approval_id}`;
    const seen = await mine.ask("GET", `${path}/change`);
    expect(dataOf<ChangeCard>(seen), id).toMatchObject({ lines: null, why });
    expect(seen.text).not.toMatch(/kept-only|αριθμό/);
    const yes = await mine.ask("POST", `${path}/approve`, { ...about(question), short_code });
    expect([yes.status, codeOf(yes)], id).toEqual([403, "ERR_NEEDS_TERMINAL"]);
    expect(await statusOf(id)).toBe("awaiting_approval");
    const no = await mine.ask("POST", `${path}/deny`, about(question));
    expect(no.status, no.text).toBe(200);
    expect(await statusOf(id)).toBe("rejected");
  }
}, 120_000);

it("a change that is not in the version of its question shows no line and takes no yes", async () => {
  // stands in: a change that was written anew after its question. The kernel does not let that happen, and the page looks for itself.
  const other = await pageInside(shop, {
    ports: (real) => {
      const { review } = real;
      if (review === undefined) throw new Error("the command gives the page the changes");
      const present = async (id: string) => {
        const found = await review.present(id);
        return found && { ...found, candidate_sha256: "0".repeat(64) };
      };
      return { ...real, review: { ...review, present } };
    },
  });
  try {
    const mine = await phoneFor({ acts_for_owner: true }, other);
    await waiting("cand-other", "rule.other", "Γράφε με ρήματα");
    const { short_code } = await ask("cand-other");
    const [question] = await seenBy(mine);
    if (question === undefined) throw new Error("the phone sees no question");
    const path = `/approvals/${question.approval_id}`;
    const seen = await mine.ask("GET", `${path}/change`);
    expect([seen.status, codeOf(seen)]).toEqual([409, "ERR_STALE_BASE"]);
    expect(seen.text).not.toContain("ρήματα");
    const yes = await mine.ask("POST", `${path}/approve`, { ...about(question), short_code });
    expect([yes.status, codeOf(yes)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
    const no = await mine.ask("POST", `${path}/deny`, about(question));
    expect(no.status, no.text).toBe(200);
  } finally {
    await other.close();
  }
}, 120_000);

it("a phone whose mark is taken back has lost the open question at once", async () => {
  const mine = await phoneFor({ acts_for_owner: true });
  await waiting("cand-2", RULE, "Γράφε με σειρά");
  const { approval } = await ask("cand-2");
  expect(await seenBy(mine)).toHaveLength(1);
  expect((await shop.cli(["devices", "disallow", mine.id])).exit).toBe(0);
  expect(await seenBy(mine)).toEqual([]);
  const no = await mine.ask("POST", `/approvals/${approval.approval_id}/deny`, {
    ...command(),
    expected_revision: approval.decision_revision,
    payload_sha256: approval.payload_sha256,
  });
  expect(codeOf(no)).toBe("ERR_NOT_OPEN");
  expect(await statusOf("cand-2")).toBe("awaiting_approval");
  // The question is still the one of the owner, who sees all of the change here.
  const yes = await shop.cli(["evolve", "approve", "cand-2", "--yes"]);
  expect(yes.exit, yes.err).toBe(0);
  expect(await statusOf("cand-2")).toBe("approved");
}, 120_000);

it("a change that asks for a new right comes to no phone, and the owner says yes to it at the computer", async () => {
  const mine = await phoneFor({ acts_for_owner: true });
  const line = "Δες πρώτα το https://files.example/list";
  const read = await waiting("cand-3", "rule.studio", line);
  await waiting("cand-4", "rule.terminal", `${line} και μετά γράψε`);
  for (const id of ["cand-3", "cand-4"])
    await expect(ask(id)).rejects.toMatchObject({ code: "ERR_ASKS_FOR_RIGHTS" });
  expect(await seenBy(mine)).toEqual([]);
  const wish = { ...command(), candidate_sha256: read };
  const studio = await page.owner.post("/evolve/candidates/cand-3/approve", wish);
  expect(studio.status, studio.text).toBe(200);
  const terminal = await shop.cli(["evolve", "approve", "cand-4", "--yes"]);
  expect(terminal.exit, terminal.err).toBe(0);
  // Whoever says yes there reads what it asks for.
  expect(`${terminal.err}${terminal.out}`).toContain("files.example");
  expect([await statusOf("cand-3"), await statusOf("cand-4")]).toEqual(["approved", "approved"]);
}, 120_000);
