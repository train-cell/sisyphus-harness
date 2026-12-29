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

const unavailable = () => ({
  status: 503,
  contentType: "application/json",
  body: JSON.stringify({
    v: 1,
    ok: false,
    error: {
      code: "ERR_UNAVAILABLE",
      message: "This is not available here.",
      retry: "after_reconcile",
    },
  }),
});

test("a read that fails says so, and offers to try again", async ({ page }) => {
  await page.route(/\/api\/v1\/(?:costs|record-numbers)/, (route) => route.fulfill(unavailable()));
  await signIn(page, analyticsUrl(), await web.anotherCode());
  // Both reads are shown as failed, so there are two notices: the first one says it.
  await expect(page.getByRole("alert").first()).toContainText(
    /This does not work now|Αυτό δεν γίνεται τώρα/,
  );
  await expect(
    page.getByRole("button", { name: /^(?:Try again|Δοκίμασε ξανά)$/ }).first(),
  ).toBeVisible();
});

test("a number nobody measured is 'not measured', never 0", async ({ page }) => {
  // The costs of a month in which some calls have no known price: the sum is what is known, and nothing that is not known reads 0.
  const unknown = { sum: 0, unknown: 1 };
  const group = {
    taskClass: "code",
    tries: 1,
    verified: 1,
    inputFresh: unknown,
    inputCached: unknown,
    output: unknown,
    usd: unknown,
    unpriced: 0,
    usdPerVerified: null,
  };
  // stands in: a costs group with unknown prices, which the terminal writes only after a model call whose price is not in its table; such a call is not made in a test, so the group is answered here.
  await page.route(/\/api\/v1\/costs/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          since: null,
          report: { groups: [group], all: { ...group, cacheShare: null } },
          isWhole: false,
          shared: { tokens: null, usd: null },
          at_most_tokens: 0,
          later_day: null,
        },
      },
    }),
  );
  await signIn(page, analyticsUrl(), await web.anotherCode());
  const kinds = page.getByRole("region", {
    name: /Cost by kind of task|Κόστος ανά είδος εργασίας/,
  });
  // The group's row: tries and verified are counted, so the cells after them are the unknown numbers: read, written, cost, per passed.
  const costs = kinds.getByRole("row").nth(1).getByRole("cell");
  for (const index of [2, 3, 4, 5])
    await expect(costs.nth(index)).toHaveText(/^(?:not measured|δεν μετρήθηκε)$/);
});

test("work of a model on this computer has no price, and the page says so and not 0", async ({
  page,
}) => {
  expect((await stage.shop.cli(["run", "Τι είναι αυτό;"])).exit).toBe(0);
  await signIn(page, analyticsUrl(), await web.anotherCode());
  const main = page.getByRole("main");
  await expect(main.getByText(/^(?:no price|χωρίς τιμή)$/).first()).toBeVisible();
  await expect(
    main.getByText(/a model on this computer did it|την έκανε μοντέλο αυτού του υπολογιστή/),
  ).toBeVisible();
  // Of the table only: that nothing belongs to no single task is a true zero.
  const kinds = page.getByRole("region", {
    name: /Cost by kind of task|Κόστος ανά είδος εργασίας/,
  });
  await expect(kinds.getByRole("cell", { name: /\$/ })).toHaveCount(0);
});
