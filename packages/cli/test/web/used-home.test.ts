/**
 * The page of the files names everything that a home really has (plan §14, §16.3). The home here was used: a run with a change, a snapshot,
 * a session, spans, a change of the harness that was proposed, a job, a phone, a webhook with a secret, a hook, a persona with its version
 * before, notes that the memory program has read, and what the page itself writes. A folder that a later part adds has to get a row, or a
 * person reads that the page does not know it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteStorage } from "@harness/bff";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { FINDS, NOTES, putEverywhere } from "../support/everywhere.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

/** The played machine of the workshop: files that a kernel of a test reads for its sensors. No real home has them. */
const OF_THE_TEST = ["sensors"];

let shop: Workshop;
let page: PageInside;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  await putEverywhere(shop, "ordinaryword");
  page = await pageInside(shop);
}, 300_000);
afterAll(async () => {
  await page.close();
  await closeReplays();
  await shop.close();
});

it("a home that was used has no folder and no file without a row", async () => {
  const { revision } = await page.owner.read<{ revision: string | null }>("/soul");
  const wish = { command_id: "cmd-used-home-1", expected_revision: revision };
  const saved = await page.owner.change("PUT", "/soul", { ...wish, text: "Μίλα απλά.\n" });
  expect(saved.status, saved.text).toBe(200);
  await page.owner.read(`/memory/search?project_id=${NOTES}&q=${encodeURIComponent(FINDS)}`);
  expect((await shop.cli(["doctor", "--json"])).screen).not.toBe("");
  expect((await shop.cli(["hooks", "--json"])).exit).toBe(0);

  const storage = await page.owner.read<SiteStorage>("/storage");
  expect(storage.others).toEqual(OF_THE_TEST);
  const there = storage.rows.filter(({ state }) => state !== "missing").map(({ id }) => id);
  expect(there).toEqual(
    expect.arrayContaining([
      ...["config", "persona", "persona_before", "memory", "hooks", "live_hooks", "store"],
      ...["secrets", "ledger", "run"],
    ]),
  );
  // Nothing that the harness cannot make again is offered for the hand.
  const mayGo = storage.rows.filter(({ may }) => may !== "never").map(({ id }) => id);
  expect(mayGo.sort()).toEqual([
    ...["backups", "cache", "live_blueprints", "live_hooks", "logs"],
    ...["recordings", "scratch", "voice_tmp"],
  ]);
}, 120_000);

it("a folder that no row knows is named, so the test above can find one", async () => {
  mkdirSync(join(shop.at.home, "of-a-later-part"));
  writeFileSync(join(shop.at.home, "of-a-later-part", "x"), "x");
  const { others } = await page.owner.read<SiteStorage>("/storage");
  expect(others).toEqual(["of-a-later-part", ...OF_THE_TEST]);
});
