/**
 * A change of the harness and a paired phone at the page (plan §13 function 3, D67). The kernel lets a device of the owner decide one, and the page
 * shows a phone no line of it, so the page takes only a no from there. A change that asks for new rights never comes to a phone at all.
 */
import { randomUUID } from "node:crypto";
import type { OpenApprovals } from "@harness/bff/wire";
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

async function phoneFor(wish: object): Promise<Phone> {
  const { words } = dataOf<{ words: string }>(await page.owner.post("/devices/pair", wish));
  const paired = await typeWords(page.server, page.certificate, words, "phone");
  expect(paired.status, paired.text).toBe(201);
  return new Phone(page.server, page.certificate, paired);
}
const seenBy = async (who: { read<T>(path: string): Promise<T> }) =>
  (await who.read<OpenApprovals>("/approvals")).questions;

it("a phone says no to a change, and its yes goes to the computer, where all of the change is shown", async () => {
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
