/** `/approve` for a job that a run proposes (plan H9), over the real kernel: it belongs to no run, and it is shown whole and answered here too. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { proposeJob } from "../../../gateways/test/whatsapp/cards.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let shop: Workshop;
let at: Opened;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("unused"))]);
});
beforeEach(async () => {
  at = new Opened(shop);
  await at.desk.open();
});
afterEach(async () => {
  await at.desk.close(5_000);
  await at.kernel.close();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
const jobs = async () => (await shop.at.system.call("cron.list", { limit: 10 })).items;

it("shows the whole job, and the yes saves it", async () => {
  await proposeJob(shop.at, "task");
  // Without a code it is the question that waits longest, and that is this one.
  const answering = at.desk.submit("/approve");
  const rows = await at.asks();
  expect(rows).toContain("task: Πες μου τι άλλαξε");
  expect(rows).toContain("one time: At most: 1,000 tokens, $0.00, 10 minutes");
  expect(at.question?.shown.title).toBe("Save this job?");
  expect(await jobs()).toEqual([]);
  at.answers(true);
  await answering;
  const [job] = await jobs();
  expect(at.lines.at(-1)).toBe(`note: ✓ ${job?.name} is saved`);
});

it("and a no leaves nothing", async () => {
  const before = await jobs();
  const { short_code } = await proposeJob(shop.at, "remind");
  const answering = at.desk.submit(`/approve ${short_code}`);
  expect(await at.asks()).toContain("sends: Πάρε το φάρμακο");
  at.answers(false);
  await answering;
  expect(at.lines.at(-1)).toBe("note: refused");
  expect(await jobs()).toEqual(before);
});
