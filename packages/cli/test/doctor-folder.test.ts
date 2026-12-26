/** `doctor --json` names the app folder as `~/…` below the home folder, never with its absolute path (the answer is pasted into reports). */
import { afterAll, beforeAll, expect, it } from "vitest";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
}, 120_000);
afterAll(async () => {
  await shop.close();
});

it("names the app folder below the home folder with ~/, and never with the path of the computer", async () => {
  const said = await shop.cli(["doctor", "--no-servers", "--json"]);
  const { checks } = said.json() as { checks: { id: string; says: string; next?: string }[] };
  const home = checks.find(({ id }) => id === "home");
  expect(home?.says.startsWith("~/")).toBe(true);
  for (const text of [home?.says ?? "", home?.next ?? "", said.out]) {
    expect(text).not.toContain(shop.env.APP_HOME ?? "");
    expect(text).not.toContain(shop.env.HOME ?? "");
  }
});
