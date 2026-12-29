/** The memory pages in each look (320, 390, 768 and 1440 pixels, dark and light, Greek and English), and with the keyboard alone. */

import type { Page } from "@playwright/test";
import { writeNote } from "../../../packages/cli/test/support/notes.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;

test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  await shop.scene([says(text("Γεια."))]);
  await writeNote(shop, {
    rel: "10_episodic/dyn.md",
    title: "Θύρα του API",
    body: "Η θύρα του API είναι 8080 και δεν αλλάζει.",
  });
  await writeNote(shop, {
    rel: "20_semantic/plan.md",
    title: "Launch plan",
    body: "The codename is Nightjar.",
    head: ["probation: yes"],
  });
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** The page has read what it shows: its loading words are gone. Nothing is checked or drawn before that. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…|Searching…|Ψάχνω…)$/)).toHaveCount(0);
}

const SIZES = {
  narrow: [320, 800],
  phone: [390, 844],
  middle: [768, 1024],
  wide: [1440, 900],
} as const;
const LOOKS = [
  ["dark", "el"],
  ["light", "en"],
  ["dark", "en"],
  ["light", "el"],
] as const;

test.describe("the memory pages", () => {
  for (const [size, [width, height]] of Object.entries(SIZES))
    for (const [theme, language] of LOOKS)
      test(`stands in ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        const name = (view: string) => `memory-${size}-${theme}-${language}-${view}`;
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        const address = new URL(web.url);
        await signIn(page, `${address.origin}/learn/memory`, await web.anotherCode());
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await settled(page);
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("1-explorer"), true);

        // The search, then the first hit read in full.
        await page.getByRole("textbox", { name: /What to look for|Τι ψάχνεις/ }).fill("θύρα");
        await page.getByRole("button", { name: /^(?:Search|Ψάξε)$/ }).click();
        await expect(page.getByRole("region", { name: /Results|Αποτελέσματα/ })).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("2-results"), true);

        await page.goto(`${address.origin}/learn/memory/inbox`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await settled(page);
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("3-inbox"), true);
      });
});

test("the search and the reading of a note work with the keyboard alone", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, `${new URL(web.url).origin}/learn/memory`, await web.anotherCode());
  // Whoever has signed in stands at the content, and not somewhere in the menu, which has more places than anybody wants to walk through.
  // Tab reaches the field and Enter sends the search; Tab then reaches the read button of the hit.
  await expect(page.locator("#content")).toBeFocused();
  for (let at = 0; at < 20; at++) {
    if (
      await page
        .getByRole("textbox", { name: "What to look for" })
        .evaluate((el) => el === document.activeElement)
    )
      break;
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("textbox", { name: "What to look for" })).toBeFocused();
  await page.keyboard.type("θύρα");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Results" })).toBeVisible();
  for (let at = 0; at < 40; at++) {
    if (
      await page
        .getByRole("button", { name: "Read it: Θύρα του API" })
        .evaluate((el) => el === document.activeElement)
    )
      break;
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("button", { name: "Read it: Θύρα του API" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "The note" })).toContainText("Θύρα του API");
});

test("the first stop of a page leads past the menu, to its content", async ({ page, context }) => {
  await prefers(context, { language: "en" });
  await signIn(page, `${new URL(web.url).origin}/learn/memory`, await web.anotherCode());
  // Somebody who comes back has a session already: the browser begins at the top, and so does Tab.
  await page.reload();
  const field = page.getByRole("textbox", { name: "What to look for" });
  await expect(field).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Go to the content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#content")).toBeFocused();
  await expect(page).toHaveURL(/\/learn\/memory$/);
});
