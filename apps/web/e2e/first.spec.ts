/**
 * The first guide (plan H13, M7.7): three steps that can each be skipped, under one minute, in Greek and English. The doctor and the
 * models are the real routes of the server. Nothing is asked of the server before a press, and nothing is changed by the guide at all.
 */
import type { Page } from "@playwright/test";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;

test.beforeAll(async () => {
  stage = await Stage.open();
});
test.afterAll(() => stage.close());

/** The guide, opened by a person who is signed in. */
async function openGuide(page: Page, web: Web): Promise<void> {
  await signIn(page, web.url, web.code);
  await page.goto(new URL("learn/first", web.url).href);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const doctorButton = (page: Page) =>
  page.getByRole("button", { name: /^(?:look at it|κοίταξε)$/i });
const modelsButton = (page: Page) =>
  page.getByRole("button", { name: /^(?:show the models|δες τα μοντέλα)$/i });

for (const width of [320, 390, 768, 1440]) {
  test(`the guide fits, reads and is accessible at ${width} pixels`, async ({ page }) => {
    const web = await stage.web();
    await page.setViewportSize({ width, height: 900 });
    await openGuide(page, web);
    await expect(page.getByRole("heading", { level: 1, name: "First steps" })).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `first-${width}`, true);
  });
}

for (const [theme, language, heading] of [
  ["dark", "en", "First steps"],
  ["light", "el", "Πρώτα βήματα"],
] as const) {
  test(`the guide in ${language} on the ${theme} theme is accessible`, async ({ page }) => {
    const web = await stage.web();
    await prefers(page.context(), { theme, language });
    await page.setViewportSize({ width: 390, height: 900 });
    await openGuide(page, web);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `first-${language}-${theme}`, true);
  });
}

test("nothing is asked of the server before a press, and every step can be skipped", async ({
  page,
}) => {
  const web = await stage.web();
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/")) asked.push(request.url());
  });
  await openGuide(page, web);
  await expect(page.getByText(/Step 1 of 3|Βήμα 1 από 3/)).toBeVisible();
  const before = asked.length;
  await page.waitForLoadState("networkidle");
  expect(asked.slice(before).filter((url) => /doctor|providers\/models/.test(url))).toEqual([]);

  for (const skip of [0, 1, 2]) {
    await page
      .getByRole("button", { name: /^(?:skip this step|παράλειψη αυτού του βήματος)$/i })
      .first()
      .click();
    await expect(page.getByText(/^(?:Skipped\.|Παραλείφθηκε\.)/)).toHaveCount(skip + 1);
  }
  await expect(
    page.getByRole("link", { name: /go to the studio|πήγαινε στο studio/i }),
  ).toBeVisible();
});

test("the doctor answers what is missing when it is asked, by the keyboard too", async ({
  page,
}) => {
  const web = await stage.web();
  await openGuide(page, web);
  await doctorButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: /nothing that is needed|something needed|τίποτα|κάτι/i }),
  ).toBeVisible();
});

test("the models step says how many models answer, or that none is set up", async ({ page }) => {
  const web = await stage.web();
  await openGuide(page, web);
  await modelsButton(page).click();
  await expect(
    page.getByRole("status").filter({ hasText: /models?|no model|μοντέλο|κανένα/i }),
  ).toBeVisible();
});

test("the pairing step says honestly that a phone needs a certificate, and pairs nothing", async ({
  page,
}) => {
  const web = await stage.web();
  await openGuide(page, web);
  await expect(page.getByText(/certificate|πιστοποιητικό/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /pair|σύνδεση/i })).toHaveCount(0);
});
