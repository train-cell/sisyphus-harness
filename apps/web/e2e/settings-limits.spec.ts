/** Limits (plan §14, J1) through the real server. The page shows how much may work at once on this computer, as the hardware measure says
 * it, the free space, the budget of away mode, and the command that measures again. The budgets of the owner are read from the file
 * config/limits.json by the kernel: each limit with what is used and held of it, and a file that cannot be read is said so in red. */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("limits", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/limits`, await web.anotherCode());
  };

  test("shows what may run at once, and whether the measure is measured or careful", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const atOnce = page.getByRole("region", { name: "At once" });
    await expect(atOnce.getByText("Runs")).toBeVisible();
    await expect(atOnce.getByText("Scheduled jobs")).toBeVisible();
    await expect(
      atOnce.getByText(
        /Measured on this computer with this version\.|Not measured with this version\./,
      ),
    ).toBeVisible();
  });

  test("says how to measure again, with the command that the server names", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // The program's name is the brand's command, which the server gives in its session answer (packages/cli/src/web/ports.ts).
    await expect(page.getByRole("main").locator("code")).toHaveText(
      `${BRAND.command} bench hardware`,
    );
  });

  // The file of the limits is the person's own, in the home of the test; the page reads it again at each request.
  const limitsFile = () => join(stage.shop.at.home, "config", "limits.json");
  const writeLimits = (text: string) => {
    mkdirSync(dirname(limitsFile()), { recursive: true });
    writeFileSync(limitsFile(), text);
  };
  const budgetList = (page: Page) =>
    page.getByRole("list", { name: "How much you allow to be spent" });

  test("without a file, nothing may cost money, and no limit is set by the owner", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByText("You have written no limit yet, so nothing that costs money is allowed."),
    ).toBeVisible();
    await expect(budgetList(page).locator("li", { hasText: /^Today/ })).toContainText("Default");
  });

  test("a file that cannot be read is said in red, with its path, and counts again when it is fixed", async ({
    page,
    context,
  }) => {
    writeLimits("{ this is not json");
    try {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      await expect(
        page.getByText(
          "The file of the limits cannot be read. Until it is repaired, no call is allowed.",
        ),
      ).toBeVisible();
      const reason = page.getByText(/config\/limits\.json cannot be used/);
      await expect(reason).toBeVisible();
      await expect(reason).toHaveClass(/text-fail/);
    } finally {
      rmSync(limitsFile(), { force: true });
    }
    await page.reload();
    await settled(page);
    await expect(
      page.getByText("You have written no limit yet, so nothing that costs money is allowed."),
    ).toBeVisible();
  });

  test("a limit of the file shows with the owner's mark, and what is left of it", async ({
    page,
    context,
  }) => {
    writeLimits(
      JSON.stringify({ day: { max_cost_usd: 2 }, providers: { local: { max_tokens: 100000 } } }),
    );
    try {
      await prefers(context, { language: "en" });
      await open(page);
      await settled(page);
      await expect(budgetList(page).locator("li", { hasText: /^Today/ })).toContainText(
        "From your file",
      );
      await expect(
        budgetList(page).locator("li", { hasText: "Provider local, today" }),
      ).toContainText("100,000 tokens");
    } finally {
      rmSync(limitsFile(), { force: true });
    }
  });

  test("what is left of a limit whose use nobody has read is not measured, and never without a limit", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const row = (scope: string, limit_tokens: number | null) => ({
      ...{ scope, name: null, set_by: "owner", limit_tokens, limit_usd: null },
      ...{ used_tokens: null, used_usd: null, held_tokens: null, left_tokens: null },
      ...{ left_usd: null, unknown_price_calls: null },
    });
    await page.route(/\/api\/v1\/budget$/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            ...{ state: "set", reason: null, trials: [] },
            rows: [row("day", 5_000), row("month", null)],
          },
        },
      }),
    );
    await open(page);
    await settled(page);
    await expect(budgetList(page).locator("li", { hasText: /^Today/ })).toContainText(
      "LeftNot measured",
    );
    await expect(budgetList(page).locator("li", { hasText: /^This month/ })).toContainText(
      "LeftNo limit",
    );
  });

  test("the away budget shows the values that a person set, and not that there is no limit", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("kernel.away_mode_set", {
      until_utc: new Date(Date.now() + 3_600_000).toISOString(),
      reason: "a test of the budget",
      max_cost_usd: 1.5,
      max_tokens: 4000,
    });
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const away = page.getByRole("region", { name: "Away mode" });
    await expect(away.getByText("4,000")).toBeVisible();
    await expect(away.getByText("No limit of its own")).toHaveCount(0);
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
          page.getByRole("heading", { level: 1, name: /^(?:Limits|Όρια)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-limits-${size}-${theme}-${language}`, true);
      });
});
