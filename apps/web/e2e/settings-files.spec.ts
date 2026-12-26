/** Files (plan §14, H13) through the real server and the home of the test. The page lists
 * the sizes of what the harness keeps under its folder, whether each may go, and the newest copy of the ledger. It changes and deletes nothing;
 * the folders of the project are on their own page, which this one links to, and no text of a secret reaches this page. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** The played machine of the workshop: files that a kernel of a test reads for its sensors. No real home has them. */
const OF_THE_TEST = ["sensors"];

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

  test("lists what the harness keeps under its folder, with its size and whether it may go", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Files" })).toBeVisible();
    const list = page.getByRole("list", { name: "The harness" });
    const logs = list.getByRole("listitem").filter({ hasText: "logs" });
    await expect(logs).toContainText("You may delete it while the harness is stopped");
    const copies = list.getByRole("listitem").filter({ hasText: "state/backups" });
    await expect(copies).toContainText("You may delete the older copies, never the newest");
    const config = list.getByRole("listitem").filter({ hasText: "config" });
    await expect(config).toContainText("Do not delete");
    await expect(config).toContainText("Your settings");
  });

  test("names what lies in the folder and has no row", async ({ page, context }) => {
    writeFileSync(join(stage.shop.at.home, "nobody-knows-this.txt"), "x");
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const others = page.getByRole("list", { name: /^Also in this folder/ });
    await expect(others.getByRole("listitem")).toHaveText([
      "nobody-knows-this.txt",
      ...OF_THE_TEST,
    ]);
    rmSync(join(stage.shop.at.home, "nobody-knows-this.txt"));
    await page.reload();
    await settled(page);
    // Every other folder of the home has a row.
    await expect(others.getByRole("listitem")).toHaveText(OF_THE_TEST);
  });

  test("the newest copy of the ledger is shown with its name, its time and its size", async ({
    page,
    context,
  }) => {
    const copy = "ledger-v1-1767225600000-aaaaaaaa.sqlite";
    mkdirSync(join(stage.shop.at.home, "state", "backups"), { recursive: true });
    writeFileSync(join(stage.shop.at.home, "state", "backups", copy), "copy");
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByText("Newest copy of the ledger")).toBeVisible();
    await expect(page.getByText(`state/backups/${copy}`)).toBeVisible();
    await expect(page.getByText(/^Made /)).toBeVisible();
  });

  test("the folders of the project are one link to their own page, and nothing of them is read here", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const link = page.getByRole("link", { name: "Open the project tree" });
    await expect(link).toHaveAttribute("href", "/work/files");
    await expect(page.locator("body")).not.toContainText(SECRET);
    await expect(page.getByRole("list", { name: "Files" })).toHaveCount(0);
  });

  test("changes and deletes nothing: the page has no delete or change button", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("button", { name: /delete|remove|clean|change/i })).toHaveCount(0);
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
