/** Tool servers (plan §14, H9, J2) through the real server and the person's own file. A server is written there and starts nothing; a
 * removal takes it out of the own file only. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("tool servers", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/tools`, await web.anotherCode());
  };

  test("a fresh shop has no tool server, and the page says that the add starts nothing", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await expect(page.getByText("No tool server yet")).toBeVisible();
    await expect(page.getByText("Add one below.")).toBeVisible();
  });

  test("a server is added to the own file, listed with its program, and removed again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await page.getByRole("textbox", { name: "Name of the server" }).fill("notes-tool");
    await page.getByRole("textbox", { name: "Program to run" }).fill("node");
    await page
      .getByRole("textbox", { name: "Arguments, one line each" })
      .fill("server.js\n--quiet");
    await page.getByRole("button", { name: "Add the server" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Added" })).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: "notes-tool" });
    await expect(row).toContainText("node server.js --quiet");
    await expect(row).toContainText("Your own file, for every project");
    // It starts nothing: the page says so and no run was asked for.
    await expect(
      page.getByText("It starts nothing: a run asks before it starts one."),
    ).toBeVisible();

    await row.getByRole("button", { name: "Remove notes-tool" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Removed" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "notes-tool" })).toHaveCount(0);
  });

  test("the add can be sent with the keyboard alone", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const name = page.getByRole("textbox", { name: "Name of the server" });
    await name.focus();
    await page.keyboard.type("keys-tool");
    await page.getByRole("textbox", { name: "Program to run" }).focus();
    await page.keyboard.type("node");
    await page.getByRole("button", { name: "Add the server" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "Add the server" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Added" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "keys-tool" })).toBeVisible();
    // Tidy the own file again, so that the looks below start from none.
    await page
      .getByRole("listitem")
      .filter({ hasText: "keys-tool" })
      .getByRole("button", { name: "Remove keys-tool" })
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the server" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Removed" })).toBeVisible();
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
          page.getByRole("heading", { level: 1, name: /^(?:Tool servers|Διακομιστές εργαλείων)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-tools-${size}-${theme}-${language}`, true);
      });
});
