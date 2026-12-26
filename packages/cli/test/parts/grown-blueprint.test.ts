/**
 * A cron blueprint that the store has live is an offer of a job (plan §12, point 5): the cron service lists it beside the owner's own jobs,
 * and it registers nothing. A job runs only when the owner has registered it with a schedule of their own.
 * stands in: none. The real kernel, the real gate and the real store; the model is the replay server of the workshop.
 */
import { fileURLToPath } from "node:url";
import { CronService, SystemClock } from "@harness/cron";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { calendarOf } from "../../src/gateway/calendar.ts";
import { writeLiveBlueprints } from "../../src/parts/live-blueprints.ts";
import { Changes, folderTexts } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/blueprint-offer", import.meta.url));
const PART = "blueprint-offer";
const PLACE = { kind: "cron_blueprint", ring: "ring_2b" } as const;

let shop: Workshop;
let changes: Changes;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await changes.tried("blueprint-1", PART, folderTexts(FIXTURE), PLACE);
}, 300_000);
afterAll(() => shop.close());

/** The cron service of this workshop, reading the blueprints that the store has live, as the program copies them. */
async function service(): Promise<CronService> {
  const offersFolders = await writeLiveBlueprints(shop.at.owner, shop.at.home);
  return new CronService({
    call: shop.at.owner.call.bind(shop.at.owner),
    clock: new SystemClock(),
    offersFolders,
  });
}

describe("a cron blueprint that the store has live is an offer of a job", () => {
  it("is listed beside the owner's jobs as an offer, and no job is registered", async () => {
    const lines = await (await service()).list();
    expect(lines).toEqual([
      expect.objectContaining({
        job_id: `offer:${PART}`,
        name: PART,
        job: null,
        schedule: null,
        next: null,
        problem: null,
      }),
    ]);
    const page = await shop.at.owner.call("cron.list", { limit: 50, cursor: null });
    expect(page.items).toEqual([]);
  });

  it("is no longer listed once it is put away", async () => {
    const off = await shop.cli(["plugin", "off", PART]);
    expect(off.exit, off.out + off.err).toBe(0);
    expect(await (await service()).list()).toEqual([]);
  });

  it("the gateway's calendar lists the offer too: the same list that the cron service gives", async () => {
    // The part was put away by the test above: the owner turns it on again, and the offer is live again.
    const on = await shop.cli(["plugin", "on", PART]);
    expect(on.exit, on.out + on.err).toBe(0);
    const calendar = await calendarOf(shop.at.system, shop.at.home);
    expect((await calendar.list()).map(({ job_id }) => job_id)).toEqual([`offer:${PART}`]);
  });

  it("pause, resume and run of an offer are refused as an offer, and nothing is registered", async () => {
    const offer = `offer:${PART}`;
    const svc = await service();
    await expect(svc.pause(offer)).rejects.toMatchObject({ code: "ERR_CRON_OFFER" });
    await expect(svc.resume(offer)).rejects.toMatchObject({ code: "ERR_CRON_OFFER" });
    await expect(svc.runNow(offer)).rejects.toMatchObject({ code: "ERR_CRON_OFFER" });
    expect((await shop.at.owner.call("cron.list", { limit: 50, cursor: null })).items).toEqual([]);
  });
});
