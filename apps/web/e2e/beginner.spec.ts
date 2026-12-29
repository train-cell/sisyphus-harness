/**
 * What somebody meets who has just begun, or who presses the wrong thing first (plan §14, H13): each area opens with its own page.
 */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Read it."))]);
  await stage.shop.cli(["run", "--mode", "plan", "What does this do?"]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const title = (page: Page) => page.getByRole("heading", { level: 1 });

test("each area opens with the page that has its name, by a press and by its keys", async ({
  page,
}) => {
  await signIn(page, web.url, await web.anotherCode());
  const side = page.getByRole("navigation", { name: "Pages of the Studio" });
  for (const [number, name, path, first] of [
    [1, "Work", "/", null],
    [2, "Review", "/review", "Review"],
    [3, "History", "/history", "History"],
    [4, "Learn", "/learn", "What changed"],
    [5, "Settings", "/settings", "Settings"],
  ] as const) {
    await page.keyboard.press(`Alt+Digit${number}`);
    await expect(page).toHaveURL(`${origin()}${path}`);
    if (first !== null) await expect(title(page)).toHaveText(first);
    await expect(side.locator(`[aria-keyshortcuts="Alt+${number}"]`)).toHaveAttribute("href", path);
    await expect(side.locator(`[aria-keyshortcuts="Alt+${number}"]`)).toContainText(name);
  }
});
