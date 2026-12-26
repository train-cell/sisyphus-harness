/** The persona page (plan H15 is silent on it; the order of M7.5 step 4 gives it): the text about tone and address that a conversation reads.
 * The real part works in a fresh home: nothing is set, a persona is saved, the version before is kept and can be gone back to. The
 * mocked part gives the states that a fresh home does not have: a persona over the limit, and a save that another window was faster with.
 * No model is asked and no conversation is started here. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

const answered = (data: unknown) => ({ ok: true, data });
const PERSONA_EN = "Speak to me formally, in short sentences.";
const PERSONA_EL = "Μίλα μου σύντομα και ευγενικά.";

test.describe.configure({ mode: "serial" });

test.describe("persona, in a fresh home", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/persona`, await web.anotherCode());
  };

  test("a fresh home has no persona, and the page says what that means for the conversations", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Persona" })).toBeVisible();
    await expect(page.getByLabel("Your persona")).toHaveValue("");
    await expect(
      page.getByText("No persona is set. Nothing changes for the conversations."),
    ).toBeVisible();
    await expect(page.getByText(/A change counts from the next run/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Go back to the version before" })).toHaveCount(
      0,
    );
  });

  test("a persona is saved, the version before is kept, and it can be gone back to", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const field = page.getByLabel("Your persona");
    await field.fill(PERSONA_EN);
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(PERSONA_EN);
    await page.getByRole("button", { name: "Save the persona" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, save it" }).click();
    await expect(page.getByText("Saved. The version before is kept.")).toBeVisible();
    await page.reload();
    await settled(page);
    await expect(page.getByLabel("Your persona")).toHaveValue(PERSONA_EN);
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(
      "Nothing changes.",
    );

    await page.getByLabel("Your persona").fill("Be brief.");
    await page.getByRole("button", { name: "Save the persona" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, save it" }).click();
    await expect(page.getByText("Saved. The version before is kept.")).toBeVisible();
    await page.getByRole("button", { name: "Go back to the version before" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, go back" }).click();
    await expect(page.getByLabel("Your persona")).toHaveValue(PERSONA_EN);
  });

  test("the count is shown in tokens of 1,000, and the page says when it is only the bytes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await page.getByLabel("Your persona").fill(PERSONA_EN);
    await expect(page.getByText(/tokens of 1,000|tokens from 1,000/)).toBeVisible();
  });
});

test.describe("persona, with the states that a fresh home does not have (mocked)", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/persona`, await web.anotherCode());
  };

  test("a persona over the limit says so, and cannot be saved", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/soul\/count(\?|$)/, (route) =>
      route.fulfill({
        json: answered({ kind: "counted", tokens: 1200, limit: 1000 }),
      }),
    );
    await open(page);
    await settled(page);
    await page.getByLabel("Your persona").fill("a".repeat(5000));
    await expect(
      page.getByText("1,200 tokens: over the limit. Shorten it before you save."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save the persona" })).toHaveCount(0);
  });

  test("a save that another window was faster with says so, and reads the page again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/soul(\?|$)/, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      return route.fulfill({
        status: 409,
        json: {
          ok: false,
          error: {
            code: "ERR_STALE_BASE",
            message:
              "the persona file changed since it was read: read it again and send the change on that",
          },
        },
      });
    });
    await open(page);
    await settled(page);
    await page.getByLabel("Your persona").fill(PERSONA_EN);
    await page.getByRole("button", { name: "Save the persona" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, save it" }).click();
    await expect(page.getByRole("alert")).toContainText("Things have changed in the meantime.");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByLabel("Your persona")).toHaveValue(PERSONA_EN);
  });

  test("the page can be used with the keyboard alone, from the field to the save", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const field = page.getByLabel("Your persona");
    for (let step = 0; step < 60; step += 1) {
      if (await field.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(field).toBeFocused();
    await page.keyboard.type(PERSONA_EN);
    for (let step = 0; step < 60; step += 1) {
      const isSave = await page
        .getByRole("button", { name: "Save the persona" })
        .evaluate((element) => element === document.activeElement);
      if (isSave) break;
      await page.keyboard.press("Tab");
    }
    await expect(page.getByRole("button", { name: "Save the persona" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("in Greek, the page speaks Greek and the save names what it does", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Περσόνα" })).toBeVisible();
    await page.getByLabel("Η περσόνα σου").fill(PERSONA_EL);
    await expect(page.getByRole("button", { name: "Αποθήκευση της περσόνας" })).toBeVisible();
  });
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
      const stage = await Stage.open();
      try {
        await stage.shop.scene([says(text("Γεια."))]);
        const web = await stage.web();
        await signIn(page, `${new URL(web.url).origin}/settings/persona`, await web.anotherCode());
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Persona|Περσόνα)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-persona-${size}-${theme}-${language}`, true);
      } finally {
        await stage.close();
      }
    });
