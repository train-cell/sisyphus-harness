/**
 * /learn/parts (plan §10; M7.4 R11): the plugins in use, not in use, archived and restored. The page reads the kernel and the terminal's words; nothing here opens a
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

const pageUrl = () => `${new URL(web.url).origin}/learn/parts`;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: /^(?:Plugins in use|Πρόσθετα σε χρήση)$/ });
const notBuilt = (page: Page) => page.getByText(/not built yet|δεν έχει φτιαχτεί ακόμη/i);

test("the page is shown, and not the words that it is not built yet", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(heading(page)).toBeVisible();
  await expect(notBuilt(page)).toHaveCount(0);
});

test("an empty page says so in words of a person", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(page.getByText(/No plugin yet|Κανένα πρόσθετο ακόμη/)).toBeVisible();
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
    await picture(page, `learn-parts-${width}-${theme}-${language}`, true);
    await context.close();
  }
});
