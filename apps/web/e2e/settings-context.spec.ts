/** Context and tokenizer (plan §12, H9, §14) through the real server. The page shows how much of the window of each model a conversation may
 * use before it is shortened, and how exact the count of tokens is. It only reads: a new measurement cannot be asked for here yet, and the
 * page says so. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("context and tokenizer", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
  };

  test("shows the window of each model and the share of it that a conversation may use", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Context and tokenizer" }),
    ).toBeVisible();
    const model = page.getByRole("listitem").filter({ hasText: "replay-model" });
    await expect(model).toContainText("128,000");
    await expect(model).toContainText("Shortened at");
    await expect(page.getByText("The default for every model")).toBeVisible();
  });

  test("a fresh shop counts by estimate, and the page says that nothing is measured yet", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    // The kernel keeps one profile for every model: the estimate. Nothing is measured on a fresh shop.
    await expect(
      page.getByText("Estimated. The count takes a little more, never less."),
    ).toBeVisible();
    await expect(page.getByText("Estimated, not measured yet")).toBeVisible();
  });

  test("measuring again is not possible from here, and the page says so", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByText("You cannot ask for a new measurement from here yet."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /measure/i })).toHaveCount(0);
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
          page.getByRole("heading", {
            level: 1,
            name: /^(?:Context and tokenizer|Πλαίσιο και μετρητής)$/,
          }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-context-${size}-${theme}-${language}`, true);
      });
});

test.describe("context and tokenizer, with a measured drift", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    // One model with its own name, so that a profile of it can be shown beside it.
    const file = join(stage.shop.at.home, "config", "models.json");
    mkdirSync(join(stage.shop.at.home, "config"), { recursive: true });
    const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    writeFileSync(
      file,
      JSON.stringify({
        ...current,
        providers: [
          ...(current.providers ?? []),
          {
            id: "planted",
            dialect: "openai",
            base_url: "http://127.0.0.1:9/v1",
            models: [{ id: "first" }],
          },
        ],
      }),
    );
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("a profile with a measured drift says how far the count is off, and what counted it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    // A measured profile, as the server lists it: the fields that the page reads. A profile needs a measure, which no test makes here.
    await page.route(/\/api\/v1\/tokenizer\/status(\?|$)/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            items: [
              {
                profile: {
                  profile_id: "tokenizer-first",
                  model_id: "first",
                  count_method: "exact",
                  observed_drift_mape: 0.031,
                  status: "verified",
                  updated_at: "2026-12-26T10:00:00Z",
                },
                parity: "passed",
                needs_diagnosis: false,
              },
            ],
          },
        },
      }),
    );
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
    await settled(page);
    const row = page.getByRole("listitem").filter({ hasText: "first" }).first();
    await expect(row).toContainText("Measured: off by about 3% on average");
    await expect(page.getByText("Counted exactly, with the tokenizer of the model.")).toBeVisible();
  });

  test("while a list does not answer, the page says so and shows no number in its place", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    for (const path of ["tokenizer/status", "context-policies"])
      await page.route(new RegExp(`/api/v1/${path}(\\?|$)`), (route) =>
        route.fulfill({
          status: 503,
          json: { ok: false, error: { code: "ERR_KERNEL_UNAVAILABLE", message: "gone" } },
        }),
      );
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
    const row = page.getByRole("listitem").filter({ hasText: "first" }).first();
    for (const name of ["Shortened at", "Setting that counts", "How exact the count is"])
      await expect(row).toContainText(`${name}Could not be read`);
    await expect(row).not.toContainText("Estimated");
    await expect(row).not.toContainText("%");
  });

  test("a model without a profile says that its count is estimated", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/tokenizer\/status(\?|$)/, (route) =>
      route.fulfill({ json: { ok: true, data: { items: [] } } }),
    );
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
    await settled(page);
    const row = page.getByRole("listitem").filter({ hasText: "first" }).first();
    await expect(row).toContainText("Estimated, not measured yet");
  });
});
