/**
 * The sign-in by the address of the desktop window (plan H13, M7.7): `#code=` in the address signs the page in as if the code had been
 * typed, and the address keeps no trace of the code. The command `web` is the real one, with its real kernel, and the browser is a real
 * one. A wrong or old code shows the normal field.
 */
import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage } from "./support/stage.ts";

let stage: Stage;

test.beforeAll(async () => {
  stage = await Stage.open();
});
test.afterAll(() => stage.close());

const signedIn = (page: Page) =>
  expect(
    page
      .getByRole("navigation", { name: /studio/i })
      .or(page.getByRole("button", { name: /^(?:menu|μενού)$/i })),
  ).toBeVisible();

test("signs in with the code in the address, and the address keeps no trace of it", async ({
  page,
}) => {
  const web = await stage.web();
  const code = web.code;
  const sent: string[] = [];
  page.on("request", (request) => {
    sent.push(request.url());
    for (const value of Object.values(request.headers())) sent.push(value);
  });
  await page.goto(`${web.url}#code=${code}`);
  await signedIn(page);
  expect(page.url()).toBe(web.url);
  expect(sent.some((text) => text.includes(code))).toBe(false);
});

test("a code in the address that was used before shows the normal field and no session", async ({
  browser,
}) => {
  const web = await stage.web();
  const code = web.code;
  // The first window uses the code. The second one, in a context of its own, is refused.
  const first = await browser.newContext();
  const firstPage = await first.newPage();
  await firstPage.goto(`${web.url}#code=${code}`);
  await signedIn(firstPage);
  await first.close();

  const second = await browser.newContext();
  const page = await second.newPage();
  await page.goto(`${web.url}#code=${code}`);
  await expect(page.getByRole("textbox", { name: /code|κωδικός/i })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(/not right|σωστός/i);
  // Only the window of the desktop app opens the page so, and nobody there has a terminal beside it.
  await expect(page.getByText(/Sign In Again.*⌘R/)).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await second.close();
});

test("a wrong code in the address shows the normal field, and the typed code still works", async ({
  page,
}) => {
  const web = await stage.web();
  await page.goto(`${web.url}#code=ZZZZ-ZZZZ`);
  await expect(page.getByRole("textbox", { name: /code|κωδικός/i })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(/not right|σωστός/i);
  expect(page.url()).toBe(web.url);
  await page.getByRole("textbox", { name: /code|κωδικός/i }).fill(web.code);
  await page.keyboard.press("Enter");
  await signedIn(page);
});

/** Sign In Again (⌘R) of the desktop window opens the page so while its session still holds. */
test("a code that came to a page with a session is not used after the sign-out", async ({
  page,
}) => {
  const web = await stage.web();
  await signIn(page, web.url, web.code);
  const signIns: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/v1/auth/session"))
      signIns.push(request.url());
  });
  await page.goto(`${web.url}?opened=2#code=${await web.anotherCode()}`);
  await signedIn(page);
  await page.getByRole("button", { name: /^(?:sign out|αποσύνδεση)$/i }).click();
  const field = page.getByRole("textbox", { name: /code|κωδικός/i });
  await expect(field).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(field).toHaveValue("");
  expect(signIns).toEqual([]);
});

test("signing out does not send the code of the address again, and the field is empty", async ({
  page,
}) => {
  const web = await stage.web();
  const code = web.code;
  const signIns: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/v1/auth/session")) {
      signIns.push(request.postData() ?? "");
    }
  });
  await page.goto(`${web.url}#code=${code}`);
  await signedIn(page);
  expect(signIns).toHaveLength(1);

  await page.getByRole("button", { name: /^(?:sign out|αποσύνδεση)$/i }).click();
  const field = page.getByRole("textbox", { name: /code|κωδικός/i });
  await expect(field).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(field).toHaveValue("");
  await expect(page.locator("#code-problem")).toBeEmpty();
  expect(signIns).toHaveLength(1);
});
