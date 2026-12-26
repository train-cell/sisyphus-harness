/** The diagnosis (plan §14, H13) through the real command, kernel and doctor. The page reads and changes nothing: no request of it
 * writes, and every check the doctor gives is listed with its state in words. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("the diagnosis", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/diagnosis`, await web.anotherCode());
  };

  test("lists each check of the doctor with its state in words", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const checks = page.getByRole("main").getByRole("listitem");
    await expect(checks.first()).toBeVisible();
    expect(await checks.count()).toBeGreaterThan(5);
    // The name and the state are two elements of one item, so their text runs together: the state word is found inside it.
    for (const check of await checks.all()) await expect(check).toContainText(/OK|Limited|Missing/);
    await expect(page.getByRole("main").getByText("Node.js", { exact: true })).toBeVisible();
  });

  test("changes nothing: the page sends no write, and reads again on request", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // Listens only once the page has its data: the sign-in of the test is a write of its own, and is not the page's.
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/") && request.method() !== "GET")
        writes.push(`${request.method()} ${request.url()}`);
    });
    const again = page.waitForResponse((answer) => answer.url().includes("/api/v1/doctor"));
    await page.getByRole("button", { name: "Read again" }).click();
    expect((await again).status()).toBe(200);
    expect(writes).toEqual([]);
  });

  test("in Greek, a sentence that has words of the page is said in Greek, and the server's own sentence stays where it has none", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    // The ownership check of a fresh and sound home says that it is in order: the page has the Greek of that sentence.
    const item = page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: "Τα δικά του μέρη" });
    await expect(item).toContainText("σε τάξη");
    await expect(item).not.toContainText("in order");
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
          page.getByRole("heading", { level: 1, name: /^(?:Diagnosis|Διάγνωση)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-diagnosis-${size}-${theme}-${language}`, true);
      });
});
