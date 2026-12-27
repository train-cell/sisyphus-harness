/** The list of runs when there are more of them than one page holds (plan H13 "History"): the page says that there are more, and shows
 * them when asked. The runs are real: each is begun by the command, and the model is not asked anything by them. */
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** How many runs one page of the list holds. One more than that makes a second page. */
const PAGE = 50;

let stage: Stage;
let web: Web;

/** Each run is a program of its own that is a client of the kernel until it has ended, and the kernel refuses the 65th client. On a slow computer
 * so many runs would work at the same time, so the next one waits until most places are free: those that have
 * just begun are not counted yet. */
const hasRoom = () =>
  expect
    .poll(
      async () => {
        const { clients, max_clients } = await stage.shop.at.system.call(
          "kernel.resource_status",
          {},
        );
        return clients < max_clients / 4;
      },
      { timeout: 120_000 },
    )
    .toBe(true);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  for (let number = 0; number <= PAGE; number++) {
    await hasRoom();
    await stage.begins(`Βήμα ${number}`);
  }
  web = await stage.web();
});
test.afterAll(() => stage.close());

test("the list says that there are more runs, and that sentence goes when the next page is shown", async ({
  page,
}) => {
  await signIn(page, `${new URL(web.url).origin}/history`, await web.anotherCode());
  const main = page.getByRole("main");
  const more = main.getByText(
    /^There are more runs\. Show more to see them\.$|^Υπάρχουν κι άλλες εκτελέσεις\. Δείξε περισσότερες για να τις δεις\.$/,
  );
  await expect(more).toBeVisible();
  await main.getByRole("button", { name: /^Show more$|^Δείξε περισσότερες$/ }).click();
  await expect(more).toHaveCount(0);
});

/** The sizes the sentence is seen at: narrow and wide, both themes, both languages. */
const SIZES = [
  { width: 390, theme: "light", language: "en" },
  { width: 390, theme: "dark", language: "el" },
  { width: 1440, theme: "light", language: "el" },
  { width: 1440, theme: "dark", language: "en" },
] as const;

test("the sentence about more runs fits and is accessible at every size", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, `${new URL(web.url).origin}/history`, await web.anotherCode());
    await expect(
      page
        .getByRole("main")
        .getByText(/^There are more runs\./)
        .or(page.getByRole("main").getByText(/^Υπάρχουν κι άλλες εκτελέσεις\./)),
    ).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `history-more-${width}-${theme}-${language}`, true);
    await context.close();
  }
});
