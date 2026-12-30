/**
 * The first guide (plan H13, M7.7): three steps that can each be skipped, under one minute, in Greek and English. The doctor and the
 * models are the real routes of the server. Nothing is asked of the server before a press, and nothing is changed by the guide but the
 * mark that it was seen.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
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
  page.getByRole("button", { name: /^(?:look for models|ψάξε για μοντέλα)$/i });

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
  expect(asked.slice(before).filter((url) => /doctor|providers\/answering/.test(url))).toEqual([]);

  for (const skip of [0, 1, 2]) {
    await page
      .getByRole("button", { name: /^(?:skip this step|παράλειψη αυτού του βήματος)$/i })
      .first()
      .click();
    const skipped = page.getByText(/^(?:Skipped\.|Παραλείφθηκε\.)/);
    await expect(skipped).toHaveCount(skip + 1);
    // The button has gone, and whoever uses the keyboard goes on from the words in its place.
    await expect(skipped.nth(skip)).toBeFocused();
  }
  await expect(
    page.getByRole("link", { name: /go to the studio|πήγαινε στο studio/i }),
  ).toBeVisible();
});

test("the doctor answers what is missing when it is asked, by the keyboard too", async ({
  page,
}) => {
  const web = await stage.web();
  ports([await freePort()]);
  await openGuide(page, web);
  await doctorButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: /nothing that is needed|something needed|τίποτα|κάτι/i }),
  ).toBeVisible();
});

test("what the doctor finds is said in Greek on a Greek page, as the diagnosis says it", async ({
  page,
  context,
}) => {
  const web = await stage.web();
  ports([await freePort()]);
  await prefers(context, { language: "el" });
  await openGuide(page, web);
  await doctorButton(page).click();
  const own = page.getByRole("listitem").filter({ hasText: "Τα δικά του κομμάτια" });
  await expect(own).toContainText("Είναι σε τάξη.");
  await expect(own.locator('[lang="en"]')).toHaveCount(0);
  // A sentence with a value has it in Greek too, and nothing English is left beside it.
  const node = page.getByRole("listitem").filter({ hasText: "Node.js" });
  await expect(node).toContainText(`Η έκδοση ${process.versions.node} είναι αρκετά νέα.`);
  await expect(page.getByRole("listitem").locator('[lang="en"]')).toHaveCount(0);
  await isAccessible(page);
});

test("the models step finds the server that answers, and says what to do when none does", async ({
  page,
}) => {
  const web = await stage.web();
  await openGuide(page, web);
  ports([await freePort()]);
  await modelsButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: /^No model server/ })).toBeVisible();
  const server = createServer((_request, response) => {
    const data = [{ id: "small-model" }, { id: "<b>bold</b>" }];
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    ports([port]);
    await modelsButton(page).click();
    await expect(page.getByRole("status").filter({ hasText: /^One model server/ })).toBeVisible();
    // A name comes from another program, so it is text and never a part of the page.
    await expect(page.getByText(`Port ${port}: small-model, <b>bold</b>`)).toBeVisible();
    await expect(page.locator("code", { hasText: /models find$/ })).toBeVisible();
    await isAccessible(page);
  } finally {
    server.close();
  }
});

/** So many words a minute most people read of a text that is not theirs, a little less than what is measured for a text on paper. */
const WORDS_A_MINUTE = 230;

for (const [language, looks, models] of [
  ["en", "Look at it", "Look for models"],
  ["el", "Κοίταξε", "Ψάξε για μοντέλα"],
] as const)
  test(`the guide takes less than a minute with every word read and every answer waited for, ${language}`, async ({
    page,
    context,
  }) => {
    const web = await stage.web();
    ports([await freePort()]);
    await prefers(context, { language, theme: "light" });
    await openGuide(page, web);
    const words = await page.locator("main").innerText();
    const began = Date.now();
    await page.getByRole("button", { name: looks, exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /\S/ })).toHaveCount(1);
    await page.getByRole("button", { name: models, exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /\S/ })).toHaveCount(2);
    const waited = (Date.now() - began) / 1_000;
    const read = ((words.match(/\p{L}+/gu) ?? []).length / WORDS_A_MINUTE) * 60;
    expect(waited + read, `${waited} s for the answers, ${read} s for the words`).toBeLessThan(60);
  });

test("the first page offers the guide once, on this computer and not in one browser", async ({
  page,
  browser,
}) => {
  const fresh = await Stage.open();
  try {
    const web = await fresh.web();
    await page.setViewportSize({ width: 390, height: 900 });
    await signIn(page, web.url, web.code);
    const card = page.getByRole("region", { name: "New here?" });
    await expect(card).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, "first-card", true);
    await card.getByRole("button", { name: "Not now" }).click();
    await expect(card).toHaveCount(0);
    const other = await (await browser.newContext()).newPage();
    await signIn(other, web.url, await web.anotherCode());
    await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
    await other.waitForLoadState("networkidle");
    await expect(other.getByRole("region", { name: "New here?" })).toHaveCount(0);
    await other.context().close();
  } finally {
    await fresh.close();
  }
});

test("whoever opens the guide has seen it", async ({ page }) => {
  const fresh = await Stage.open();
  try {
    const web = await fresh.web();
    await signIn(page, web.url, web.code);
    await page.getByRole("link", { name: "Open the first steps" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "First steps" })).toBeVisible();
    await page.getByRole("link", { name: "Go to the Studio" }).click();
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("First steps");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("region", { name: "New here?" })).toHaveCount(0);
  } finally {
    await fresh.close();
  }
});

/** The ports that the page may ask. The usual ones belong to the person's own programs, and no test speaks to them. */
function ports(ask_ports: readonly number[]): void {
  const folder = join(stage.shop.at.home, "config");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "models.json"), JSON.stringify({ ask_ports }), { mode: 0o600 });
}

/** A port at which nobody listens. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("the pairing step says honestly that a phone needs a certificate, and pairs nothing", async ({
  page,
}) => {
  const web = await stage.web();
  await openGuide(page, web);
  await expect(page.getByText(/certificate|πιστοποιητικό/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /pair|σύνδεση/i })).toHaveCount(0);
  // Phones are paired in one place, and this step shows the way there.
  await page.getByRole("link", { name: "Channels and webhooks" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Channels and webhooks" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect a phone" })).toBeVisible();
});
