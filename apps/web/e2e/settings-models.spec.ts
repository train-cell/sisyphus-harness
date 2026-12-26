/** Models and keys (plan §14, H9, J2) through the real server, kernel and models file: a model that was never measured says so, a key is
 * written and never shown, and a default changes only when the server has saved it. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

test.describe("models and keys", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    // Two models, and a key name for the provider: the page has something to choose and a key to write.
    stage.shop.models({
      default: "replay/replay-model",
      providers: [
        {
          id: "replay",
          dialect: "openai",
          base_url: "http://127.0.0.1:9/v1",
          secret: "replay-key",
          models: [
            { id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 },
            { id: "second-model", context_window: null, max_output_tokens: null },
          ],
        },
      ],
    });
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/models`, await web.anotherCode());
  };

  test("a model that was never measured says so, and names the command that measures it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const models = page.getByRole("table", { name: "Every model and its level" });
    await expect(models.getByRole("row", { name: /second-model/ })).toContainText(
      "Not measured yet",
    );
    await expect(page.locator("code", { hasText: "sisyphus bench model" })).toBeVisible();
  });

  // The numbers of the table are grouped as the other numbers of the app are (R25): 128,000 and not 128000.
  test("the context window and the output limit are grouped, not plain digits", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const models = page.getByRole("table", { name: "Every model and its level" });
    const row = models.getByRole("row", { name: /replay-model/ });
    await expect(row).toContainText("128,000");
    await expect(row).toContainText("4,096");
    await expect(row).not.toContainText("128000");
  });

  test("a key is written, is never shown, and the page then says that one is set; it can be removed", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const keys = page.getByRole("region", { name: "Keys" });
    await expect(keys).toContainText("No key is set");
    await keys.getByRole("textbox", { name: "Key value" }).fill("test-key-value-7731");
    await keys.getByRole("button", { name: "Write the key" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Written" })).toBeVisible();
    await expect(keys.getByRole("textbox", { name: "Key value" })).toHaveValue("");
    await expect(page.locator("body")).not.toContainText("test-key-value-7731");
    await expect(keys).toContainText("A key is set");
    await keys.getByRole("button", { name: "Remove the key" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the key" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Removed" })).toBeVisible();
    await expect(keys).toContainText("No key is set");
  });

  test("the default changes only when the server has saved it", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const choice = page.getByRole("combobox", { name: "Default model" });
    await expect(choice).toHaveValue("replay/replay-model");
    await choice.selectOption("second-model");
    await page.getByRole("button", { name: "Make it the default" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Make it the default" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Default model" })).toHaveValue(
      "replay/second-model",
    );
  });

  test("a window that holds an old default is refused, and shows the default that is saved", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const first = page.getByRole("combobox", { name: "Default model" });
    // A second window of the same person, opened before the first one changes the default. It holds the file as it is now.
    // The same person in the same browser: the window is signed in already, so it only goes to the page.
    const second = await context.newPage();
    await second.goto(`${new URL(web.url).origin}/settings/models`);
    const held = second.getByRole("combobox", { name: "Default model" });
    const before = await held.inputValue();
    const other = before.endsWith("/second-model") ? "replay/replay-model" : "replay/second-model";

    // The first window saves the other model as the default.
    await first.selectOption(other);
    await page.getByRole("button", { name: "Make it the default" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Make it the default" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

    // The second window writes the file it holds: the server refuses it, and says that something else changed.
    await held.selectOption(before);
    await second.getByRole("button", { name: "Make it the default" }).click();
    await second.getByRole("dialog").getByRole("button", { name: "Make it the default" }).click();
    await expect(
      second.getByText(
        "Something else changed this since you looked at it. It is shown as it is now: look at it, and choose again.",
      ),
    ).toBeVisible();
    await expect(second.getByRole("status").filter({ hasText: "Saved" })).toHaveCount(0);
    // It is shown as it is now: the default that was saved, not the one it held.
    await expect(held).toHaveValue(other);
    await second.reload();
    await expect(second.getByRole("combobox", { name: "Default model" })).toHaveValue(other);
    await second.close();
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
        await expect(page.getByRole("table").first()).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-models-${size}-${theme}-${language}`, true);
      });
});
