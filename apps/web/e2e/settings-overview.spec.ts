/** The overview of the settings (plan §14, H9) through the real command, kernel and server: what is on and its default, a switch that
 * changes only when the server has said so, what waits, what is missing, and the four looks of the matrix. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

test.describe("the overview of the settings", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings`, await web.anotherCode());
  };

  test("the switches say their default, their cost and how to take them back", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const growth = page.getByRole("switch", { name: "Growth" });
    await expect(growth).toHaveAttribute("aria-checked", "false");
    const facts = page.getByRole("region", { name: "What is on" });
    await expect(facts).toContainText("Off. A missing or broken settings file counts as off.");
    await expect(facts).toContainText("Not measured yet");
    await expect(facts).toContainText("Switch it off again here.");
  });

  test("a switch shows its new state only after the server has saved it, and it can be taken back", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const growth = page.getByRole("switch", { name: "Growth" });
    await growth.click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect(growth).toHaveAttribute("aria-checked", "true");
    await growth.click();
    await expect(growth).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  });

  test("what is missing is listed with its reason, and what is not on the server is a normal state", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const missing = page.getByRole("region", { name: "What is missing" });
    await expect(missing).toContainText("is not on the server yet.");
    await expect(missing).not.toContainText("undefined");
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
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.getByRole("switch").first()).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-overview-${size}-${theme}-${language}`, true);
      });
});
