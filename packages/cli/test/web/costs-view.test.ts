/**
 * The costs of the month through the page's API, with the real kernel (plan §15; M7.4 R18): the same numbers as the terminal's `costs`
 * gives for the same kernel, and nothing is counted again on the page.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { costsOf } from "../../src/commands/costs.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

it("the costs of the page are the terminal's own account of the month, the same numbers", async () => {
  const response = await ask("/api/v1/costs");
  expect(response.status).toBe(200);
  const json = (await response.json()) as {
    data: { since: string | null; isWhole: boolean; shared: unknown; report: unknown };
  };
  const told = await costsOf(shop.at.system);
  expect(json.data.since).toBe(told.since);
  expect(json.data.isWhole).toBe(told.isWhole);
  expect(json.data.shared).toEqual(told.shared);
  expect(json.data.report).toEqual(JSON.parse(JSON.stringify(told.report)));
});

it("the page asks no change of the costs: a write is refused", async () => {
  const response = await ask("/api/v1/costs", { method: "POST", body: {} });
  expect(response.status).toBeGreaterThanOrEqual(400);
});
