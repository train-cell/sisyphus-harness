/** Context and tokenizer (plan §12, H9, §14) through the real server. The page shows how much of the window of each model a conversation may
 * use before it is shortened, and how exact the count of tokens is. It only reads: measuring again is a command that costs, and it is not on
 * the server yet, so the page says so. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("context and tokenizer", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
  };

  test("shows the window of each model and the share of it that a conversation may use", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Context and tokenizer" }),
    ).toBeVisible();
    const model = page.getByRole("listitem").filter({ hasText: "replay-model" });
    await expect(model).toContainText("128,000");
    await expect(model).toContainText("Shortened at");
    await expect(page.getByText("The default for every model")).toBeVisible();
  });

  test("a fresh shop counts by estimate, and the page says that nothing is measured yet", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // The kernel keeps one profile for every model: the estimate. Nothing is measured on a fresh shop.
    await expect(page.getByText("Counted by estimated.")).toBeVisible();
    await expect(page.getByText("Estimated, not measured yet")).toBeVisible();
  });

  test("measuring again is not on the server yet, and the page says why", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByText("Measuring the count again is not on the server yet."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /measure/i })).toHaveCount(0);
  });

  for (const [size, [width, height]] of Object.entries({
    narrow: [320, 800],
    phone: [390, 844],
    middle: [768, 1024],
    wide: [1440, 900],
  } as const))
    for (const [theme, language] of [
      ["dark", "el"],
      ["light", "en"],
      ["dark", "en"],
      ["light", "el"],
    ] as const)
      test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await open(page);
        await settled(page);
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: /^(?:Context and tokenizer|Πλαίσιο και μετρητής)$/,
          }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-context-${size}-${theme}-${language}`, true);
      });
});
