/**
 * The turns of one run in the History (plan H13 "Turn inspector", §14): the turns at the side, one turn in the middle, what the model
 * had in it, its hooks, its compaction, what changed from the turn before, and who did it and why. The run is real; only the model is
 * played. A turn that the kernel did not keep says so, and is never shown as 0.
 */
import type { Page } from "@playwright/test";
import { bash } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let run = "";

test.beforeAll(async () => {
  stage = await Stage.open();
  // Two turns: the first one calls a tool, the second one answers.
  await stage.shop.scene([bash("echo ένα", "c1"), says(text("Γεια σου."))]);
  run = await stage.begins("Πες γεια με μια εντολή", "--mode", "accept-edits");
  const { system } = stage.shop.at;
  await expect
    .poll(async () => (await system.call("run.get", { run_id: run })).state)
    .toBe("succeeded");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const turnUrl = (hash = "") => `${origin()}/history/run/${run}${hash}`;
const turnHeading = (page: Page, number: number) =>
  page
    .getByRole("main")
    .getByRole("heading", { level: 2, name: new RegExp(`^(?:Turn|Γύρος) ${number}\\b`) });

test.describe("a turn of a run", () => {
  test("is listed with the other turns, and shows what the model had in it", async ({ page }) => {
    await signIn(page, turnUrl(), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: /Turns of a run|Γύροι της εκτέλεσης/ }),
    ).toBeVisible();
    await expect(main.getByRole("link", { name: /^(?:Turn|Γύρος) 1$/ })).toBeVisible();
    await expect(main.getByRole("link", { name: /^(?:Turn|Γύρος) 2$/ })).toBeVisible();
    await expect(
      main.getByRole("table", { name: /Tokens by part|Τι είχε το μοντέλο/ }),
    ).toBeVisible();
    await expect(main.getByRole("row", { name: /System|Σύστημα/ })).toBeVisible();
    await expect(
      main.getByText(/Looking at a turn changes nothing|Η προβολή ενός γύρου/).first(),
    ).toBeVisible();
  });

  test("is kept in the address: a reload keeps it, and the change from the turn before is shown", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    await expect(page).toHaveURL(/#turn=2$/);
    await expect(turnHeading(page, 2)).toBeVisible();
    await page.reload();
    await expect(turnHeading(page, 2)).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByText(/Compared with turn 1|Σε σύγκριση με τον γύρο 1/)
        .first(),
    ).toBeVisible();
  });

  test("the first turn of a run has nothing before it in that run, and says so", async ({
    page,
  }) => {
    await signIn(page, turnUrl("#turn=1"), await web.anotherCode());
    await expect(turnHeading(page, 1)).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByText(/first turn of this run|πρώτος γύρος αυτής της εκτέλεσης/)
        .first(),
    ).toBeVisible();
  });

  test("a turn that was not kept says so, and no part is shown as 0", async ({ page }) => {
    // Stands in: the kernel keeps every snapshot of a real run; this answer is the one of a snapshot that is gone.
    await page.route("**/api/v1/sessions/*/snapshots/*", (route) =>
      route.fulfill({
        status: 404,
        json: {
          v: 1,
          ok: false,
          error: { code: "ERR_NOT_FOUND", message: "no such turn", retry: false },
        },
      }),
    );
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    const main = page.getByRole("main");
    await expect(
      main.getByText(/Nothing was kept of this turn|Δεν κρατήθηκε τίποτα από αυτόν τον γύρο/).first(),
    ).toBeVisible();
    await expect(main.getByRole("cell", { name: "0", exact: true })).toHaveCount(0);
  });
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "light", language: "en" },
  { width: 1440, theme: "dark", language: "el" },
] as const;

test("the turn fits and is accessible at every size", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, turnUrl("#turn=2"), await web.anotherCode());
    await expect(turnHeading(page, 2)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `history-turn-${width}-${theme}-${language}`, true);
    await context.close();
  }
});
