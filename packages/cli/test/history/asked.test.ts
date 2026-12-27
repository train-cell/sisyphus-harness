/**
 * A change of the harness that went out as a question, for example to the phone of the person (plan §13 function 3, D67). At the computer the
 * same short code leads to the whole change, so nobody says yes here to a card.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { Opened } from "../tui/support/desk.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

/** A change that the gate has left to the owner, and the short code of the question about it. */
async function asked(id: string, line: string): Promise<string> {
  await changes.propose(id, RULE, ruleOf(line));
  await changes.decide(id, "accept");
  await changes.step("promotion.start_shadow", id, "pilot");
  const wish = { command_id: randomUUID(), candidate_id: id };
  return (await shop.at.system.call("promotion.ask_owner", wish)).short_code;
}
const statusOf = async (id: string) => (await changes.story(id)).status;
const openCodes = async () =>
  (await shop.at.owner.call("trust.approval_list", {})).questions.map((one) => one.short_code);

it("is shown whole before a yes, and the yes is the one of the owner", async () => {
  const code = await asked("cand-yes", "Γράφε σύντομα");
  const alone = await shop.cli(["approve", code]);
  expect(alone.exit).not.toBe(0);
  expect(await statusOf("cand-yes")).toBe("awaiting_approval");
  // Another revision than the one that was seen is none that anybody has read.
  const stale = await shop.cli(["approve", code, "--yes", "--revision", "7"]);
  expect([stale.exit, await statusOf("cand-yes")]).toEqual([2, "awaiting_approval"]);

  const yes = await shop.cli(["approve", code.toLowerCase(), "--yes"]);
  expect(yes.exit, yes.err).toBe(0);
  for (const part of [RULE, "Γράφε σύντομα", "nothing else got worse"])
    expect(`${yes.err}${yes.out}`).toContain(part);
  expect(await statusOf("cand-yes")).toBe("approved");
  // The same change is not asked about once more.
  expect(await openCodes()).not.toContain(code);
  // A part has one open change at a time, and the next test brings another one.
  expect((await shop.cli(["undo", "cand-yes", "--yes"])).exit).toBe(0);
});

it("ends with a no, which needs no second word", async () => {
  const code = await asked("cand-no", "Γράφε στα γερμανικά");
  const no = await shop.cli(["deny", code]);
  expect(no.exit, no.err).toBe(0);
  expect(await statusOf("cand-no")).toBe("rejected");
  expect(await openCodes()).not.toContain(code);
});

it("stands behind the questions of the runs on the screen, and opens there as the change", async () => {
  const code = await asked("cand-screen", "Γράφε με σειρά");
  const at = new Opened(shop);
  await at.desk.open();
  await shop.scene([bash("touch x"), says(text("Έγινε."))]);
  const going = shop.cli(["run", "Φτιάξε το x", "--wait-minutes", "5"]);
  await expect.poll(openCodes, { timeout: 20_000 }).toHaveLength(2);
  const first = at.desk.submit("/approve");
  await at.asks();
  expect(at.question?.shown.runId).not.toBe("cand-screen");
  at.answers(true);
  await first;
  await going;

  const second = at.desk.submit(`/approve ${code}`);
  await at.asks();
  expect(at.question?.shown.runId).toBe("cand-screen");
  expect(at.question?.shown.text).toContain("Γράφε με σειρά");
  at.answers(true);
  await second;
  expect(await statusOf("cand-screen")).toBe("approved");
});
