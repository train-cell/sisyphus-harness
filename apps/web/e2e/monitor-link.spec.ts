/**
 * The link from a run's page to the hardware monitor of this computer (plan §14, R26): the button opens the monitor of
 * `app/computer.tsx`, the same one as the palette's. A real run, a real kernel and a real web program; no fixture.
 */
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;

test("the waterfall leads to the monitor of this computer, and opens that one", async ({
  page,
}) => {
  const runId = await stage.begins("Ένα βήμα για το μόνιτορ");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const name = /^This computer$|^Αυτός ο υπολογιστής$/;
  await page.getByRole("main").getByRole("button", { name }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  // The monitor asks the kernel every two seconds while it is open: it is closed here, before the teardown.
  await dialog.getByRole("button", { name: /^Close$|^Κλείσιμο$/ }).click();
  await expect(dialog).toBeHidden();
});
