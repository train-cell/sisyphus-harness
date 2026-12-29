/** Models and keys (plan §14, H9, J2) through the real server, kernel and models file: a model that was never measured says so, a key is
 * written and never shown, and a default changes only when the server has saved it. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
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
    const models = page.getByRole("table", { name: "Every model and its profile" });
    await expect(models.getByRole("row", { name: /second-model/ })).toContainText("Not measured");
    await expect(page.locator("code", { hasText: `${BRAND.command} bench model` })).toBeVisible();
  });

  test("a model has its second names beside it, and a name whose model is gone is said", async ({
    page,
    context,
  }) => {
    const names = join(stage.shop.at.home, "config/aliases.json");
    const given = { quick: "replay/replay-model", tiny: "replay/replay-model", old: "replay/went" };
    writeFileSync(names, JSON.stringify(given), { mode: 0o600 });
    await prefers(context, { language: "el" });
    await open(page);
    const models = page.getByRole("table");
    const row = models.getByRole("row", { name: /replay-model/ });
    await expect(row).toContainText("Λέγεται και quick, tiny");
    await expect(models.getByRole("row", { name: /second-model/ })).not.toContainText("Λέγεται");
    const main = page.getByRole("main");
    await expect(main).toContainText(
      "Το όνομα old περιμένει το replay/went, που δεν είναι πια εδώ",
    );
    await expect(
      page.locator("code", { hasText: `${BRAND.command} models alias` }).first(),
    ).toBeVisible();
    await isAccessible(page);
    await picture(page, "models-names-el");
    writeFileSync(names, "{", { mode: 0o600 });
    await page.reload();
    await expect(main).toContainText("Τα δεύτερα ονόματα δεν διαβάζονται");
    await expect(row).not.toContainText("Λέγεται");
    rmSync(names);
  });

  // The numbers of the table are grouped as the other numbers of the app are (R25): 128,000 and not 128000.
  test("the context window and the output limit are grouped, not plain digits", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const models = page.getByRole("table", { name: "Every model and its profile" });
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
    await expect(keys).toContainText("no key is set");
    await keys.getByRole("textbox", { name: "Key value" }).fill("test-key-value-7731");
    await keys.getByRole("button", { name: "Save the key" }).click();
    await expect(page.getByRole("status").filter({ hasText: "The key is saved" })).toBeVisible();
    await expect(keys.getByRole("textbox", { name: "Key value" })).toHaveValue("");
    await expect(page.locator("body")).not.toContainText("test-key-value-7731");
    await expect(keys).toContainText("a key is set");
    await keys.getByRole("button", { name: "Remove the key" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the key" }).click();
    await expect(page.getByRole("status").filter({ hasText: "The key is removed" })).toBeVisible();
    await expect(keys).toContainText("no key is set");
  });

  test("a provider with several keys shows each with its state, in their order, and one of them goes alone", async ({
    page,
    context,
  }) => {
    const file = join(stage.shop.at.home, "config/models.json");
    const before = readFileSync(file, "utf8");
    const given = JSON.parse(before);
    const [{ secret, ...one }] = given.providers;
    const keys = [secret, "second-key", "third-key"];
    try {
      stage.shop.models({ ...given, providers: [{ ...one, keys }] });
      for (const name of ["second-key", "third-key"])
        await stage.shop.at.owner.call("trust.secret_set", {
          ...{ name, value: ["a-word", "of-this-test"].join("-") },
        });
      await prefers(context, { language: "en" });
      await open(page);
      const part = page.getByRole("region", { name: "Keys" });
      await expect(part).toContainText("replay has 3 keys.");
      const each = part.getByRole("group");
      await expect(each).toHaveCount(3);
      await expect(each.nth(0)).toContainText("replay-key: no key is set");
      await expect(each.nth(1)).toContainText("second-key: a key is set");
      await expect(each.nth(2)).toContainText("third-key: a key is set");
      await isAccessible(page);
      const dialog = page.getByRole("dialog");
      await each.nth(2).getByRole("button", { name: "Remove the key" }).click();
      await expect(dialog).toContainText("go on with the other keys");
      await dialog.getByRole("button", { name: "Remove the key" }).click();
      await expect(each.nth(2)).toContainText("third-key: no key is set");
      // The names of two others are still in the list, and nothing is stored under them.
      await each.nth(1).getByRole("button", { name: "Remove the key" }).click();
      await expect(dialog).toContainText("cannot be used until you write a new one");
      await expect(dialog).not.toContainText("go on with the other keys");
      await dialog.getByRole("button", { name: "Remove the key" }).click();
      await expect(each.nth(1)).toContainText("second-key: no key is set");
      // A new default keeps the list.
      const choice = page.getByRole("combobox", { name: "New default model" });
      await choice.selectOption({ label: "replay/second-model" });
      await page.getByRole("button", { name: "Make it the default" }).click();
      await dialog.getByRole("button", { name: "Make it the default" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
      expect(JSON.parse(readFileSync(file, "utf8")).providers[0].keys).toEqual(keys);
      await page.goto(`${new URL(web.url).origin}/settings/privacy`);
      const providers = page.getByRole("list", { name: "Model providers" });
      await expect(providers).toContainText("Not set yet: replay-key · Not set yet: second-key");
    } finally {
      writeFileSync(file, before);
    }
  });

  test("a key that is too long is refused as it is, and is never saved cut", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const keys = page.getByRole("region", { name: "Keys" });
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/secrets")) sent.push(request.postDataJSON().value);
    });
    // A key of a service account is longer than any line that a person types.
    const long = "k".repeat(3_000);
    await keys.getByRole("textbox", { name: "Key value" }).fill(long);
    await keys.getByRole("button", { name: "Save the key" }).click();
    await expect(keys).toContainText("a key is set");
    expect(sent).toEqual([long]);
    // One letter more than the server takes: the field keeps it, and the server says no.
    await keys.getByRole("textbox", { name: "Key value" }).fill("k".repeat(9_000));
    await keys.getByRole("button", { name: "Save the key" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    expect(sent[1]?.length).toBeGreaterThan(8_192);
    await expect(page.getByRole("status").filter({ hasText: "The key is saved" })).toHaveCount(0);
    await keys.getByRole("button", { name: "Remove the key" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove the key" }).click();
    await expect(keys).toContainText("no key is set");
  });

  test("the default changes only when the server has saved it", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const choice = page.getByRole("combobox", { name: "New default model" });
    await expect(choice).toHaveValue("replay/replay-model");
    await choice.selectOption({ label: "replay/second-model" });
    await page.getByRole("button", { name: "Make it the default" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Make it the default" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("combobox", { name: "New default model" })).toHaveValue(
      "replay/second-model",
    );
  });

  test("a window that holds an old default is refused, and shows the default that is saved", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const first = page.getByRole("combobox", { name: "New default model" });
    // A second window of the same person, opened before the first one changes the default. It holds the file as it is now.
    // The same person in the same browser: the window is signed in already, so it only goes to the page.
    const second = await context.newPage();
    await second.goto(`${new URL(web.url).origin}/settings/models`);
    const held = second.getByRole("combobox", { name: "New default model" });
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
        "Something else changed this after you looked at it. The page shows how it is now. Look at it, and choose again.",
      ),
    ).toBeVisible();
    await expect(second.getByRole("status").filter({ hasText: "Saved" })).toHaveCount(0);
    // It is shown as it is now: the default that was saved, not the one it held.
    await expect(held).toHaveValue(other);
    await second.reload();
    await expect(second.getByRole("combobox", { name: "New default model" })).toHaveValue(other);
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
