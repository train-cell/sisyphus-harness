/** Profiles (plan §14, H9, J2) through the real server and kernel. A profile is written only by a measure, so a fresh shop has none, and
 * the page says so: no profile is made up, and the page only reads. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { CAREFUL } from "../../../packages/router/src/profiles/careful.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("profiles", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/profiles`, await web.anotherCode());
  };

  test("a fresh shop has no profile, and the page says that a measure makes one", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await expect(page.getByRole("heading", { level: 1, name: "Profiles" })).toBeVisible();
    await expect(page.getByText("No profile yet")).toBeVisible();
    await expect(page.getByText(/^A profile is written when you measure a model\./)).toBeVisible();
    // Nothing is shown as verified: no row exists to say so.
    await expect(page.getByRole("table")).toHaveCount(0);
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
          page.getByRole("heading", { level: 1, name: /^(?:Profiles|Προφίλ)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-profiles-${size}-${theme}-${language}`, true);
      });
});

test("a profile that a measurement has written is on the page with its state, its date and its tools", async ({
  page,
  context,
}) => {
  const stage = await Stage.open();
  try {
    await stage.shop.scene([says(text("Γεια."))]);
    // The same call with which `bench model` writes what it has measured (packages/cli/src/commands/bench-model.ts).
    await stage.shop.at.system.call("profiles.stage", {
      ...{ profile_id: "measured-one", model_id: "replay-model", model_version: "v1" },
      ...{
        settings: { ...CAREFUL, direct_tools: ["read", "write"] },
        command_id: "cmd-measured-1",
      },
    });
    const web = await stage.web();
    await prefers(context, { language: "en" });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/settings/profiles`, await web.anotherCode());
    const row = page.getByRole("table").getByRole("row").filter({ hasText: "replay-model" });
    await expect(row).toContainText("Not verified");
    await expect(row).toContainText("No proof yet");
    await expect(row.getByRole("cell").last()).toHaveText("2");
    await expect(row).toContainText(new RegExp(`${new Date().getFullYear()}`));
    await expect(page.getByText("No profile yet")).toHaveCount(0);
    // The models page says the same of that model.
    await page.goto(`${origin}/settings/models`);
    await expect(
      page.getByRole("table").getByRole("row").filter({ hasText: "replay-model" }),
    ).toContainText("Not verified");
  } finally {
    await stage.close();
  }
});

test.describe("profiles, more than one page", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    // Two models of one provider: the profile of the second one is on the second page of the list.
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
            models: [{ id: "first" }, { id: "second" }],
          },
        ],
      }),
    );
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  // A profile as the kernel lists it: the fields that the pages read.
  const profile = (profile_id: string, model_id: string, status: "unverified" | "verified") => ({
    profile_id,
    model_id,
    status,
    updated_at: "2026-12-26T10:00:00Z",
    settings: { direct_tools: [] },
  });

  test("the models page takes the level of a model from a profile on the second page", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/profiles(\?|$)/, (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      if (cursor === null)
        return route.fulfill({
          json: {
            ok: true,
            data: { items: [profile("p-first", "first", "unverified")], next_cursor: "page-2" },
          },
        });
      return route.fulfill({
        json: {
          ok: true,
          data: { items: [profile("p-second", "second", "verified")], next_cursor: null },
        },
      });
    });
    await signIn(page, `${new URL(web.url).origin}/settings/models`, await web.anotherCode());
    await settled(page);
    const rows = page.getByRole("table").getByRole("row");
    await expect(rows.filter({ hasText: "second" })).toContainText("Verified");
    await expect(rows.filter({ hasText: "first" })).toContainText("Not verified");
  });

  test("the profiles page lists the profiles of every page", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/profiles(\?|$)/, (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      if (cursor === null)
        return route.fulfill({
          json: {
            ok: true,
            data: { items: [profile("p-first", "first", "unverified")], next_cursor: "page-2" },
          },
        });
      return route.fulfill({
        json: {
          ok: true,
          data: { items: [profile("p-second", "second", "verified")], next_cursor: null },
        },
      });
    });
    await signIn(page, `${new URL(web.url).origin}/settings/profiles`, await web.anotherCode());
    await settled(page);
    const table = page.getByRole("table");
    await expect(table.getByRole("row").filter({ hasText: "first" })).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "second" })).toContainText("Verified");
  });

  test("a second page that cannot be read is said, and is no reason to call a model unmeasured", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    let asked = 0;
    await page.route(/\/api\/v1\/profiles(\?|$)/, (route) => {
      if (new URL(route.request().url()).searchParams.get("cursor") === null)
        return route.fulfill({
          json: {
            ok: true,
            data: { items: [profile("p-first", "first", "unverified")], next_cursor: "page-2" },
          },
        });
      asked += 1;
      return route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: { code: "ERR_UNAVAILABLE", message: "gone", retry: "after_reconcile" },
        },
      });
    });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/settings/profiles`, await web.anotherCode());
    await expect(page.getByText(/^Not every profile could be read\./)).toBeVisible();
    await expect(
      page.getByRole("table").getByRole("row").filter({ hasText: "first" }),
    ).toBeVisible();
    await page.goto(`${origin}/settings/models`);
    const second = page.getByRole("table").getByRole("row").filter({ hasText: "second" });
    await expect(second).toContainText("Could not be read");
    await expect(second).not.toContainText("Not measured");
    // The page does not ask for it again and again.
    const before = asked;
    await page.waitForTimeout(1_500);
    expect(asked).toBe(before);
  });
});
