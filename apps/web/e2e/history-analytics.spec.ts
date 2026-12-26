/**
 * The analytics of this computer (plan §15; M7.4 R17): the costs of the month by kind of task, read from the terminal's own account
 * (`GET /api/v1/costs`). A number that nobody measured is "not measured", never 0, and the page says that nothing leaves the computer.
 * The runs are real; only the model is played.
 */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const analyticsUrl = () => `${new URL(web.url).origin}/history/analytics`;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: /^(?:Analytics|Αναλυτικά)$/ });
const nothingLeaves = (page: Page) =>
  page.getByText(/nothing leaves this computer|τίποτα δεν φεύγει από αυτόν τον υπολογιστή/i);

test("the page is the analytics, and says that nothing leaves this computer", async ({ page }) => {
  await signIn(page, analyticsUrl(), await web.anotherCode());
  await expect(heading(page)).toBeVisible();
  await expect(nothingLeaves(page)).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: /^(?:Record numbers|Αριθμοί εγγραφών)$/ }),
  ).toBeVisible();
});

test("a month without tasks says so, and shows no 0 as a cost", async ({ page }) => {
  // A home where nothing has run this month has no cost to show: the page says there is nothing to add up, and no figure reads 0.
  await signIn(page, analyticsUrl(), await web.anotherCode());
  await expect(
    page.getByText(/no tasks this month|Δεν υπάρχουν εργασίες αυτόν τον μήνα/i),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: /^0(?:[.,]0+)?\s*\$?$/ })).toHaveCount(0);
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "dark", language: "el" },
  { width: 1440, theme: "light", language: "en" },
] as const;

test("the analytics fit and are accessible at every size, theme and language", async ({
  browser,
}) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, analyticsUrl(), await web.anotherCode());
    await expect(heading(page)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `analytics-${width}-${theme}-${language}`, true);
    await context.close();
  }
});
