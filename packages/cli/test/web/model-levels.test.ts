/** What each model that is set up may change in the harness, for the page (Appendix J3, M7.4 R13), over the real kernel and the real `web`. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const PATH = "/api/v1/ability/levels";
let shop: Workshop;
let page: Awaited<ReturnType<typeof startPage>>;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Γεια."))]);
  page = await startPage(shop);
  ask = await signedIn(page);
}, 120_000);
afterAll(async () => {
  await stopPages();
  await closeReplays();
  await shop.close();
});

async function levels() {
  const said = await ask(PATH);
  expect(said.status).toBe(200);
  const { data } = (await said.json()) as { data: { items: { model_id: string }[] } };
  return data.items;
}

it("a model that nobody has measured has level 0 and says so, also when its server is gone", async () => {
  const unmeasured = {
    ...{ provider_id: "replay", model_id: "replay-model" },
    level: { level: 0, reason: "not_measured", evidence: null, newest: null },
  };
  expect(await levels()).toMatchObject([unmeasured]);
  await closeReplays();
  expect(await levels()).toMatchObject([{ model_id: "replay-model", level: { level: 0 } }]);
});

it("somebody who has not signed in hears nothing about the models", async () => {
  const said = await fetch(`${page.origin}${PATH}`);
  expect(said.status).toBe(401);
  expect(await said.text()).not.toContain("replay-model");
});
