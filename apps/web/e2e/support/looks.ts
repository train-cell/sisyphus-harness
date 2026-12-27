/** The looks in which every page has to stand (plan H13 "State and accessibility", Appendix D): four widths, both themes, both languages. */
import type { Page } from "@playwright/test";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./pages.ts";
import type { Web } from "./stage.ts";

const WIDTHS = { narrow: [320, 800], phone: [390, 844], middle: [768, 1024], wide: [1440, 900] };
const LOOKS = [
  ["dark", "el"],
  ["light", "en"],
  ["dark", "en"],
  ["light", "el"],
] as const;

/** The page has read what it shows: its loading words are gone. Nothing is checked or drawn before that. */
export async function settled(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** The words and numbers of the tables that stand on two lines, because their column is too narrow for them. The lines of a file may do that. */
const brokenWords = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const table of document.querySelectorAll("main table")) {
      const texts = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
        const { parentElement: around, textContent: text } = node;
        if (around === null || getComputedStyle(around).whiteSpace.startsWith("pre")) continue;
        for (const { 0: word, index } of (text ?? "").matchAll(/[\p{L}\p{N}.,]+/gu)) {
          const place = document.createRange();
          place.setStart(node, index);
          place.setEnd(node, index + word.length);
          if (word.length <= 16 && place.getClientRects().length > 1) found.push(word);
        }
      }
    }
    return found;
  });

/** Without a finding, without scrolling to the side, with whole words, and with a picture for a person. */
export async function stands(page: Page, name: string): Promise<void> {
  await isAccessible(page);
  await fitsIn(page);
  expect(await brokenWords(page)).toEqual([]);
  await picture(page, name, true);
}

/**
 * Makes a test for every look of the page at `path`. `more` goes on from there, for example into a window with a question, and calls `look`
 * for each view that has to stand as well. Letters of twice the size and a person who wants no movement are looked at in the narrowest one.
 */
export function standsInEveryLook(
  name: string,
  web: () => Web,
  path: string,
  more?: (page: Page, look: (view: string) => Promise<void>) => Promise<void>,
): void {
  test.describe(`the look of ${path}`, () => {
    for (const [size, [width = 0, height = 0]] of Object.entries(WIDTHS))
      for (const [theme, language] of LOOKS)
        test(`${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
          const look = (view: string) =>
            stands(page, `${name}-${size}-${theme}-${language}-${view}`);
          await page.setViewportSize({ width, height });
          await prefers(context, { theme, language });
          await signIn(page, new URL(path, web().url).href, await web().anotherCode());
          await settled(page);
          await look("1");
          await more?.(page, look);
        });

    for (const language of ["el", "en"])
      test(`letters of twice the size and no movement, ${language}`, async ({ page, context }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await prefers(context, { language });
        await signIn(page, new URL(path, web().url).href, await web().anotherCode());
        await settled(page);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        await stands(page, `${name}-large-${language}`);
        const moving = await page.evaluate(
          () =>
            document
              .getAnimations()
              .filter((one) => Number(one.effect?.getComputedTiming().duration ?? 0) > 1).length,
        );
        expect(moving).toBe(0);
      });
  });
}
