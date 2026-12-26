/** The diagnosis (plan §14, H13) through the real command, kernel and doctor. The page reads and changes nothing: no request of it
 * writes, and every check the doctor gives is listed with its state in words. */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Methods of the kernel that the doctor calls: they look like keys of a sentence, and are none. */
const CALLS = ["ability.hardware", "kernel.health", "kernel.version"];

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

  test("in Greek, a sentence without a value is said in Greek alone, and one with a value has the doctor's own below it", async ({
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
      .filter({ hasText: "Τα δικά του κομμάτια" });
    await expect(item).toContainText("Είναι σε τάξη.");
    await expect(item.locator('[lang="en"]')).toHaveCount(0);
    const node = page.getByRole("main").getByRole("listitem").filter({ hasText: "Node.js" });
    await expect(node).toContainText("Η έκδοση είναι αρκετά νέα.");
    await expect(node.locator('[lang="en"]')).toContainText(process.versions.node);
  });

  test("every sentence that the doctor can say has its Greek words", async ({ page, context }) => {
    await prefers(context, { language: "el" });
    // The keys as the doctor has them in its files, so a new check without Greek words fails here.
    const folder = new URL("../../../packages/cli/src/doctor/", import.meta.url);
    const code = ["checks.ts", "measured.ts"].map((file) =>
      readFileSync(new URL(file, folder), "utf8"),
    );
    const areas = [...(code[0] ?? "").matchAll(/\bid: "([a-z_]+)"/g)].map(([, id]) => id);
    expect(areas.length).toBeGreaterThan(10);
    const keys = [
      ...new Set(
        [...code.join("\n").matchAll(/"([a-z_]+)\.[a-z_]+(?:\.next)?"/g)]
          .filter(([, area]) => areas.includes(area))
          .map(([key]) => key.slice(1, -1)),
      ),
    ].filter((key) => !CALLS.includes(key));
    expect(keys.length).toBeGreaterThan(40);
    await page.route(/\/api\/v1\/doctor$/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            is_ready: false,
            checks: [...keys, "node.failed"].map((key) => ({
              ...{ id: key, name: `row ${key}`, state: "limited", says: `value of ${key}`, key },
            })),
          },
        },
      }),
    );
    await open(page);
    await expect(page.getByText("row node.failed", { exact: true })).toBeVisible();
    const silent: string[] = [];
    for (const key of [...keys, "node.failed"]) {
      const row = page
        .getByRole("listitem")
        .filter({ has: page.getByText(`row ${key}`, { exact: true }) });
      // Its name, its state and its Greek sentence.
      if ((await row.locator("> p:not([lang])").count()) !== 3) silent.push(key);
    }
    expect(silent).toEqual([]);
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
