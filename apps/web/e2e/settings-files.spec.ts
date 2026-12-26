/** Files (plan §14, H13) through the real server and the project folder of the test. The page lists the folders and files of the project, opens
 * a folder and goes back up. It changes and deletes nothing, and a file that holds secrets is listed but its text never reaches the page. */
import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** A value that stands for a secret in a file that the page must not read. Built from parts, so no file holds a word that looks like a key. */
const SECRET = ["planted", "file", "value", "4c1d8e"].join("-");

test.describe("files", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    mkdirSync(stage.shop.inProject("docs"));
    writeFileSync(stage.shop.inProject("docs/note.txt"), "σημείωση\n");
    writeFileSync(stage.shop.inProject(".env"), `TOKEN=${SECRET}\n`);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/files`, await web.anotherCode());
  };

  test("lists the folders and files of the project", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Files" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Files" })).toContainText("a.txt");
    await expect(page.getByRole("list", { name: "Files" })).toContainText("AGENTS.md");
    await expect(page.getByRole("list", { name: "Files" })).toContainText("docs");
  });

  test("opens a folder, and goes back up to the project", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const list = page.getByRole("list", { name: "Files" });
    await list
      .getByRole("listitem")
      .filter({ hasText: "docs" })
      .getByRole("button", { name: "Open" })
      .click();
    await expect(list).toContainText("note.txt");
    await expect(list).not.toContainText("a.txt");
    await page.getByRole("button", { name: "Up" }).click();
    await expect(list).toContainText("a.txt");
  });

  test("a file that holds secrets is listed as hidden, and its text never reaches the page", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const row = page
      .getByRole("list", { name: "Files" })
      .getByRole("listitem")
      .filter({ hasText: ".env" });
    await expect(row).toContainText("Hidden");
    await expect(page.locator("body")).not.toContainText(SECRET);
  });

  test("says that sizes, backups and deletions of the harness are not on the server yet", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByText("The sizes and backups of the harness are not on the server yet."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /delete/i })).toHaveCount(0);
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
          page.getByRole("heading", { level: 1, name: /^(?:Files|Αρχεία)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-files-${size}-${theme}-${language}`, true);
      });
});
