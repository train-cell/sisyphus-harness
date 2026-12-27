/**
 * /learn/gaps (plan §10; M7.4 R8): what was missing, and how often. The page reads the kernel and the terminal's words; nothing here opens a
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

const pageUrl = () => `${new URL(web.url).origin}/learn/gaps`;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: /^(?:What was missing|Τι έλειψε)$/ });
const notBuilt = (page: Page) => page.getByText(/not built yet|δεν έχει φτιαχτεί ακόμη/i);

test("the page is shown, and not the words that it is not built yet", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(heading(page)).toBeVisible();
  await expect(notBuilt(page)).toHaveCount(0);
  // Growing by itself is said as not there yet, and nothing is asked here.
  await expect(
    page.getByRole("heading", { name: /^(?:Not there yet|Δεν υπάρχει ακόμη)$/ }),
  ).toBeVisible();
});

test("an empty page says so in words of a person", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(
    page.getByText(
      /Nothing was missing in the last 30 days|Δεν έλειψε τίποτα τις τελευταίες 30 μέρες/,
    ),
  ).toBeVisible();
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
    await picture(page, `learn-gaps-${width}-${theme}-${language}`, true);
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
  await page.route(/\/api\/v1\/evolve\/gaps/, (route) => route.fulfill(unavailable()));
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(page.getByRole("alert")).toContainText(
    /This does not work now|Αυτό δεν γίνεται τώρα/,
  );
  await expect(page.getByRole("button", { name: /^(?:Try again|Δοκίμασε ξανά)$/ })).toBeVisible();
});
