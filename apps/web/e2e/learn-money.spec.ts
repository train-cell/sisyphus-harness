/**
 * /learn/money (plan §10; M7.4 R10): the month, what is held back, and go on. The page reads the kernel and the terminal's words; nothing here opens a
 * link by itself, and a change of the page is not a route of this page. The runs are real; only the model is played.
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

const pageUrl = () => `${new URL(web.url).origin}/learn/money`;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: /^(?:Cost and gain|Κόστος και όφελος)$/ });
const notBuilt = (page: Page) => page.getByText(/not built yet|δεν έχει φτιαχτεί ακόμη/i);

test("the page is shown, and not the words that it is not built yet", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(heading(page)).toBeVisible();
  await expect(notBuilt(page)).toHaveCount(0);
});

test("an empty page says so in words of a person", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(
    page.getByText(/^(?:Nothing is held back|Τίποτα δεν κρατιέται πίσω)\.$/),
  ).toBeVisible();
  // The switches of a new home are off, and no month was judged, so there is nothing that a person could let go on.
  await expect(
    page.getByText(/kill switch are off|διακόπτη ασφαλείας είναι κλειστά/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^(?:Go on|Συνέχισε)$/ })).toHaveCount(0);
  await expect(page.getByText(/evolve go-on/)).toHaveCount(0);
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "dark", language: "el" },
  { width: 1440, theme: "light", language: "en" },
] as const;

test("the page fits and is accessible at every size, theme and language", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, pageUrl(), await web.anotherCode());
    await expect(heading(page)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `learn-money-${width}-${theme}-${language}`, true);
    await context.close();
  }
});

test("a number nobody measured is 'not measured', never 0", async ({ page }) => {
  // A limit that is set, and no use of it measured: the cells say that nothing is measured, and none of them reads 0.
  const row = {
    scope: "month",
    name: null,
    set_by: "owner",
    limit_tokens: 1000,
    limit_usd: 5,
    used_tokens: null,
    held_tokens: null,
    left_tokens: null,
    used_usd: null,
    left_usd: null,
    unknown_price_calls: null,
  };
  // stands in: a budget row whose use is not measured, which the kernel shows only after a call with an unknown price; such a call is not made in a test, so the row is answered here.
  await page.route(/\/api\/v1\/budget/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          file: "config/limits.json",
          state: "read",
          reason: null,
          rows: [row],
          trials: [],
          wrong_days: [],
        },
      },
    }),
  );
  await signIn(page, pageUrl(), await web.anotherCode());
  const limits = page.getByRole("region", { name: /^(?:The limits|Τα όρια)$/ });
  await expect(limits.getByText(/^(?:not measured|δεν έχει μετρηθεί)$/).first()).toBeVisible();
  await expect(limits).not.toContainText(/(?:^|\s)0(?:[.,]0+)?\s*(?:tokens|\$)/);
});
