/** Context and tokenizer (plan §12, H9, §14) through the real server. The page shows how much of the window of each model a conversation may
 * use before it is shortened, and how exact the count of tokens is. A press measures the count again, as `models tokens` does it. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import {
  expect,
  fitsIn,
  isAccessible,
  picture,
  prefers,
  signIn,
  tabTo,
  test,
} from "./support/pages.ts";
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

  test("a fresh shop counts by estimate, and the page says from what", async ({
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
    await expect(page.getByText("Estimated from the letters")).toBeVisible();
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
    await expect(row).toContainText("Estimated from the letters");
  });
});

test.describe("context and tokenizer, measured again", () => {
  let stage: Stage;
  let web: Web;
  const CALIBRATE = /\/api\/v1\/tokenizer\/calibrate$/;

  test.beforeAll(async () => {
    stage = await Stage.open();
    // One request of a real run. The played provider says how many tokens it had, so there is something to compare.
    const usage = {
      ...{ dialect: "openai", prompt_tokens: 4_000, completion_tokens: 3, cached_tokens: 0 },
    };
    await stage.shop.scene([{ ...says(text("Ένα αρχείο.")), usage }]);
    const said = await stage.shop.cli(["run", "Τι είναι αυτό;"]);
    if (said.exit !== 0) throw new Error(said.screen);
    const file = join(stage.shop.at.home, "config", "models.json");
    const current = JSON.parse(readFileSync(file, "utf8"));
    const planted = {
      ...{ id: "planted", dialect: "openai", base_url: "http://127.0.0.1:9/v1" },
      models: [{ id: "never asked" }],
    };
    writeFileSync(file, JSON.stringify({ ...current, providers: [...current.providers, planted] }));
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/context`, await web.anotherCode());
    await settled(page);
  };

  test("a press measures every model, one after the other, and says that it works and what came out, as the terminal does", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    // The second model waits, so that the page is seen while it works.
    let goOn = () => {};
    const held = new Promise<void>((done) => {
      goOn = done;
    });
    await page.route(CALIBRATE, async (route) => {
      if (route.request().postDataJSON().provider_id === "planted") await held;
      await route.continue();
    });
    const button = page.getByRole("button", { name: "Measure now" });
    await tabTo(page, button);
    await page.keyboard.press("Enter");
    await expect(page.getByText("Measuring 2 of 2: never asked")).toBeVisible();
    await expect(button).toBeDisabled();
    const list = page.getByRole("list", { name: "What was measured" });
    // What is known already stands there while the rest is measured.
    await expect(list.getByRole("listitem")).toHaveCount(1);
    goOn();
    await expect(page.getByText("Measured. The newest numbers are below.")).toBeVisible();
    await expect(page.getByText(/^Measuring \d/)).toHaveCount(0);
    // The row of the model above says how it is counted, and nothing there denies the measurement.
    await expect(page.getByRole("main")).not.toContainText(/not measured/i);
    await expect(button).toBeEnabled();
    const [asked, never] = await list.getByRole("listitem").all();
    if (asked === undefined || never === undefined) throw new Error("two models are missing");
    // The same numbers as the command of the terminal.
    const terminal = await stage.shop.cli(["models", "tokens", "--json"]);
    const { pairs } = (terminal.json() as { models: { pairs: number }[] }).models[0] ?? {};
    expect(pairs).toBeGreaterThan(0);
    await expect(asked).toContainText("replay/replay-model");
    await expect(asked).toContainText(`Requests until now: ${pairs}.`);
    await expect(asked).toContainText("No: too few requests yet. It takes at least 40.");
    await expect(never).toContainText("planted/never asked");
    await expect(never).toContainText("Requests until now: 0.");
    await isAccessible(page);
  });

  test("what was learned is said with its numbers, and the line that switches it on has the name of the model as a shell reads it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    // To learn takes requests of eight days: calibrated.test.ts plays them. Here only the words for its answer are looked at.
    await page.route(CALIBRATE, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            ...route.request().postDataJSON(),
            ...{ model_version: "1", quantization: null, pairs: 1_240 },
            ...{ error_before_pct: 29.74, error_after_pct: 1.46, margin_pct: 3.2 },
            ...{ is_ready: true, is_switched_on: false, in_use: false, why: "switched_off" },
            ...{ worth_it: 3, worth: { near_full: 2, refused: 0, too_early: 1 } },
          },
        },
      }),
    );
    await page.getByRole("button", { name: "Μέτρησε τώρα" }).click();
    const one = page
      .getByRole("list", { name: "Τι μετρήθηκε" })
      .getByRole("listitem")
      .filter({ hasText: "planted/never asked" });
    await expect(one).toContainText("Μόνο από τα γράμματα, με μέσο λάθος 29,7%.");
    await expect(one).toContainText("Αιτήματα ως τώρα: 1.240.");
    await expect(one).toContainText("το μέσο λάθος είναι 1,5%, και το όριο είναι 3,2% πάνω");
    await expect(one).toContainText("Όχι: είναι κλειστή.");
    await expect(one).toContainText("3 φορές τις τελευταίες 30 μέρες");
    await expect(one.locator("code")).toHaveText(
      `${BRAND.command} flags set tokenizer.calibrated on --model 'never asked'`,
    );
  });

  test("a refusal says why in words, keeps what was measured before it, and the press works again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    let isGone = true;
    await page.route(CALIBRATE, (route) =>
      isGone && route.request().postDataJSON().provider_id === "planted"
        ? route.fulfill({
            status: 503,
            json: { ok: false, error: { code: "ERR_KERNEL_UNAVAILABLE", message: "gone" } },
          })
        : route.continue(),
    );
    const button = page.getByRole("button", { name: "Measure now" });
    await button.click();
    await expect(page.getByRole("alert")).toContainText("ERR_KERNEL_UNAVAILABLE");
    const rows = page.getByRole("list", { name: "What was measured" }).getByRole("listitem");
    await expect(rows).toHaveCount(1);
    isGone = false;
    await button.click();
    await expect(page.getByText("Measured. The newest numbers are below.")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(rows).toHaveCount(2);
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
      test(`what was measured stands at ${width} pixels, ${theme}, ${language}`, async ({
        page,
        context,
      }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await open(page);
        await page.getByRole("button", { name: /^(?:Measure now|Μέτρησε τώρα)$/ }).click();
        await expect(page.getByText(/^(?:Measured\.|Μετρήθηκε\.)/)).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-context-measured-${size}-${theme}-${language}`, true);
      });
});
