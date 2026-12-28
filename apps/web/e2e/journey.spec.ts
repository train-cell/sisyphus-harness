/**
 * A small journey to copy (`docs/guides/CONTRIBUTE.md`, "A journey through the page"). A journey is what a person does in the page, from the sign-in
 * to what they see at the end. The page, its server and the kernel are the real ones, in a home of their own that is gone afterwards.
 */
import { expect, fitsIn, isAccessible, signIn, test } from "./support/pages.ts";
import { Stage } from "./support/stage.ts";

let stage: Stage;
test.beforeAll(async () => {
  stage = await Stage.open();
});
test.afterAll(() => stage.close());

test("a person reads the page in Greek, and it stays Greek the next time", async ({ page }) => {
  // They sign in with the code that the terminal shows.
  const web = await stage.web();
  await signIn(page, web.url, web.code);

  // They press what they can read. A journey looks for names and labels, never for a class or a place in the page.
  await page.getByRole("button", { name: "Ελληνικά" }).click();
  await expect(page.getByRole("button", { name: "English" })).toBeVisible();

  // They come back later, and it is as they have left it.
  await page.reload();
  await expect(page.getByRole("button", { name: "English" })).toBeVisible();

  // Everybody can use the page that they see now, and nothing of it stands outside of the window.
  await isAccessible(page);
  await fitsIn(page);
});
