/**
 * What a question is about, in the language of the page (plan H13, H9): the kernel seals its sentence in English, and the person reads its own
 * words of it in Greek wherever the question stands, on the pages and on the phone. The names and the command are never changed.
 */
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { pageInside } from "../../../packages/cli/test/support/page-inside.ts";
import { bash, writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { phoneIn, TRUSTING } from "./support/phone.ts";
import { Stage, type Web } from "./support/stage.ts";

const IN_ENGLISH = /Change in "|Run in "/;
const NO_NETWORK = "ούτε μετά από ναι";
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([
    writes("νέο.txt", "ένα\nδύο\n"),
    bash("npm install", "c2"),
    says(text("Έγινε.")),
  ]);
  web = await stage.web();
});
test.afterAll(async () => stage.close());

test("a change of a file and a command are asked about in Greek on every page, and stay so when they are answered", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el" });
  const run = await stage.begins("Γράψε το αρχείο και πες την ώρα", "--wait-minutes", "10");
  const answers = async () =>
    stage.shop.cli(["approve", await stage.shop.questionCode(), "--yes"]).then(({ exit }) => exit);
  await stage.shop.questionCode();
  const at = (path: string) => new URL(path, web.url).href;
  const main = page.getByRole("main");
  await signIn(page, at("/"), web.code);
  await expect(main).toContainText('Αλλαγή στο "έργο 1" με write: "νέο.txt" (νέο, +2)');
  await expect(main).not.toContainText(IN_ENGLISH);
  await page.goto(at("/review"));
  await expect(main).toContainText('Αλλαγή στο "έργο 1" με write: "νέο.txt" (νέο, +2)');
  await expect(main).not.toContainText(IN_ENGLISH);

  await page.goto(at(`/runs/${run}`));
  // The model is on this computer, so no money can run out: the bar says so, as the terminal does.
  await expect(main).toContainText(/Απομένουν.*tokens · χωρίς τιμή · /);
  await expect(main).toContainText('Αλλαγή στο "έργο 1" με write: "νέο.txt" (νέο, +2)');
  expect(await answers()).toBe(0);
  await expect(main).toContainText('Εκτέλεση στο "έργο 1": shell: npm install');
  // Whoever reads it before the yes does not look for the mistake in the project afterwards.
  await expect(main).toContainText(NO_NETWORK);
  expect((await stage.shop.cli(["deny", await stage.shop.questionCode()])).exit).toBe(0);
  await expect(main).toContainText("Έγινε.");
  await expect(main).toContainText('Αλλαγή στο "έργο 1" με write: "νέο.txt" (νέο, +2)');
  await expect(main).not.toContainText(IN_ENGLISH);
  await isAccessible(page);
});

test.describe("on a phone", () => {
  test.use({ ...TRUSTING, viewport: { width: 390, height: 844 } });

  test("the same command is asked about in Greek, on its card and when it is looked at", async ({
    context,
  }) => {
    await stage.shop.modelSays([bash("npm ci", "c3"), says(text("Έγινε."))]);
    const inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
    try {
      const phone = await phoneIn(context, inside.server, "Κινητό", true);
      await phone.getByRole("button", { name: "Ελληνικά" }).click();
      // A phone answers what is asked after it was allowed to, so it is there first.
      await stage.begins("Πες την ώρα", "--wait-minutes", "10");
      await phone.getByRole("button", { name: "Εγκρίσεις" }).click();
      const card = phone.locator(".card").filter({ hasText: "npm ci" });
      await expect(card).toContainText('Εκτέλεση στο "έργο 1": shell: npm ci');
      await card.getByRole("button").first().click();
      await expect(phone.locator("#detail-title")).toHaveText(
        'Εκτέλεση στο "έργο 1": shell: npm ci',
      );
      await expect(phone.locator("dl")).toContainText(NO_NETWORK);
      await expect(phone.locator("body")).not.toContainText(IN_ENGLISH);
    } finally {
      await inside.close();
    }
  });
});
