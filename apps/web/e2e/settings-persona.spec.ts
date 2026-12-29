/** The persona page (plan H15 is silent on it; the order of M7.5 step 4 gives it): the text about tone and address that a conversation reads.
 * The real part works in a fresh home: nothing is set, a persona is saved, the version before is kept and can be gone back to. The
 * mocked part gives the states that a fresh home does not have: a persona over the limit, and a save that another window was faster with.
 * No model is asked and no conversation is started here. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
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
      page.getByText("You have not written a persona. The harness speaks as always."),
    ).toBeVisible();
    await expect(page.getByText(/A change counts from your next run/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Go back to the version before" })).toHaveCount(
      0,
    );
  });

  for (const [language, field, name, begins] of [
    ["en", "Your persona", "Begin with a ready text", "Calm, direct and honest."],
    ["el", "Η περσόνα σου", "Ξεκίνα από ένα έτοιμο κείμενο", "Ήρεμα, ευθέως και με ειλικρίνεια."],
  ] as const)
    test(`a ready text to begin with goes into the field and is saved by nobody but the person, ${language}`, async ({
      page,
      context,
    }) => {
      await prefers(context, { language });
      await open(page);
      await settled(page);
      await page.getByRole("button", { name }).click();
      await expect(page.getByLabel(field)).toHaveValue(new RegExp(`^${begins}`));
      await expect(page.getByRole("button", { name })).toHaveCount(0);
      // It fits, so it can be saved as it is.
      const save = language === "en" ? "Save the persona" : "Αποθήκευσε την περσόνα";
      await expect(page.getByRole("button", { name: save })).toBeVisible();
      await isAccessible(page);
      await page.reload();
      await settled(page);
      await expect(page.getByLabel(field)).toHaveValue("");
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
    await expect(page.getByText("Done. The version before is in force again.")).toBeVisible();
    await expect(page.getByLabel("Your persona")).toHaveValue(PERSONA_EN);
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(
      "Nothing changes.",
    );
  });

  test("a text that nobody has touched follows a save in another window, and typed words stay", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const field = page.getByLabel("Your persona");
    const file = join(stage.shop.at.home, "SOUL.md");
    const seen = await field.inputValue();
    const again = () => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    writeFileSync(file, "Saved in another window.");
    await expect(async () => {
      await again();
      await expect(field).toHaveValue("Saved in another window.", { timeout: 1_000 });
    }).toPass();
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(
      "Nothing changes.",
    );
    await field.fill("My own words.");
    writeFileSync(file, "And once more.");
    await expect(async () => {
      await again();
      const changes = page.getByRole("region", { name: "What changes" });
      await expect(changes).toContainText("And once more.", { timeout: 1_000 });
    }).toPass();
    await expect(field).toHaveValue("My own words.");
    writeFileSync(file, seen);
  });

  test("the count is shown in tokens of 1,000, and the page says that it is an estimate", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await page.getByLabel("Your persona").fill(PERSONA_EN);
    await expect(page.getByText(/^\d+ tokens of 1,000$/)).toBeVisible();
    await expect(page.getByText(/^This is an estimate, and it is on the safe side/)).toBeVisible();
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
      page.getByText("1,200 tokens of 1,000: too long. Shorten it before you save."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save the persona" })).toHaveCount(0);
  });

  test("a count is shown only for the text on the page, and one that fails can be asked again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    let answers: "first" | "never" | "gone" | "second" = "first";
    await page.route(/\/api\/v1\/soul\/count(\?|$)/, (route) => {
      if (answers === "never") return;
      if (answers === "gone") return route.abort();
      const tokens = answers === "first" ? 11 : 22;
      return route.fulfill({ json: answered({ kind: "counted", tokens, limit: 1000 }) });
    });
    await open(page);
    await settled(page);
    const field = page.getByLabel("Your persona");
    await field.fill("One.");
    await expect(page.getByText("11 tokens of 1,000")).toBeVisible();
    answers = "never";
    await field.fill("Two.");
    await expect(page.getByText("Counting…")).toBeVisible();
    await expect(page.getByText("11 tokens of 1,000")).toHaveCount(0);
    answers = "gone";
    await field.fill("Three.");
    await expect(page.getByText(/^The tokens cannot be counted right now/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save the persona" })).toHaveCount(0);
    answers = "second";
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("22 tokens of 1,000")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save the persona" })).toBeVisible();
  });

  test("a save whose answer is lost says that nobody knows, and never that it is saved", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/soul(\?|$)/, (route) =>
      route.request().method() === "PUT" ? route.abort() : route.fallback(),
    );
    await open(page);
    await settled(page);
    await page.getByLabel("Your persona").fill(PERSONA_EN);
    await page.getByRole("button", { name: "Save the persona" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, save it" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await expect(page.getByText("Saved. The version before is kept.")).toHaveCount(0);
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
    await expect(page.getByRole("button", { name: "Read the text in force again" })).toBeVisible();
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
    await expect(page.getByRole("button", { name: "Αποθήκευσε την περσόνα" })).toBeVisible();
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
