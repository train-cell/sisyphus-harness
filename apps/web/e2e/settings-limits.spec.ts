/** Limits (plan §14, J1) through the real server. The page shows how much may work at once on this computer, as the hardware measure says
 * it, the free space, the budget of away mode, and the command that measures again. It says which budgets are not on the server yet. */

import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("limits", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/limits`, await web.anotherCode());
  };

  test("shows what may run at once, and whether the measure is measured or careful", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const atOnce = page.getByRole("region", { name: "At once" });
    await expect(atOnce.getByText("Runs")).toBeVisible();
    await expect(atOnce.getByText("Background jobs")).toBeVisible();
    await expect(
      atOnce.getByText(
        /Measured on this computer with this version\.|Not measured with this version yet/,
      ),
    ).toBeVisible();
  });

  test("says how to measure again, with the command that the server names", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // The program's name is the brand's command, which the server gives in its session answer (packages/cli/src/web/ports.ts).
    await expect(page.getByRole("main").locator("code")).toHaveText(
      `${BRAND.command} bench hardware`,
    );
  });

  test("says that the budgets per turn, day and month are not on the server yet", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByText("Budgets per turn, per day and per month are not on the server yet."),
    ).toBeVisible();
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
          page.getByRole("heading", { level: 1, name: /^(?:Limits|Όρια)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-limits-${size}-${theme}-${language}`, true);
      });
});
