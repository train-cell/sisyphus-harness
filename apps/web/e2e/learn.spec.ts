/**
 * The area "Learn" as a whole (plan §14, H13 "Learn"): every address of it opens a page of its own with one head and the way to the others,
 * a page that is not built yet says so, and a change of the harness is shown in one line that says how it stands, what it does and whose it is.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import {
  Changes,
  RULE,
  ruleOf,
  SETTING,
  settingOf,
} from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Each address with its file and its title in both languages. */
const PAGES = [
  ["/learn", "changes", "What changed", "Τι άλλαξε"],
  ["/learn/approve", "approve", "To approve", "Για έγκριση"],
  ["/learn/change", "change", "Before and after", "Πριν και μετά"],
  ["/learn/refused", "refused", "Refused", "Όσες απορρίφθηκαν"],
  ["/learn/gaps", "gaps", "What was missing", "Τι έλειψε"],
  ["/learn/ideas", "ideas", "Ideas from outside", "Ιδέες από έξω"],
  ["/learn/money", "money", "Cost and gain", "Κόστος και όφελος"],
  ["/learn/parts", "parts", "Plugins in use", "Πρόσθετα σε χρήση"],
  ["/learn/safety", "safety", "Safety and limits", "Ασφάλεια και όρια"],
] as const;

const NOT_BUILT = /This page is not built yet|Αυτή η σελίδα δεν έχει φτιαχτεί ακόμη/;
/** Whether the file of a page is nothing but the sentence that it is not built. Then the page has to say so, and else it must not. */
const isBuilt = (file: string): boolean =>
  !readFileSync(new URL(`../src/studio/learn/${file}.tsx`, import.meta.url), "utf8").includes(
    "return <NotBuilt",
  );

let stage: Stage;
let web: Web;

test.beforeAll(async () => {
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  const changes = await Changes.in(shop);
  await changes.propose("ch-refused", SETTING, settingOf(0.6, 3_000));
  await changes.decide("ch-refused", "reject");
  // What a person has taught waits for the yes from the beginning.
  await changes.propose("ch-taught", RULE, ruleOf("Απάντα πάντα στα ελληνικά."), "lesson-greek");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const main = (page: Page) => page.getByRole("main");

for (const [at, language] of (["en", "el"] as const).entries())
  test(`every address of the area opens its page, and leads to all the others, ${language}`, async ({
    page,
    context,
  }) => {
    await prefers(context, { language, theme: at === 0 ? "dark" : "light" });
    await page.setViewportSize({ width: 320, height: 800 });
    await signIn(page, origin(), await web.anotherCode());
    for (const [path, file, ...titles] of PAGES) {
      await page.goto(`${origin()}${path}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(titles[at] ?? "");
      const ways = main(page).getByRole("navigation", {
        name: /^(?:Pages about learning|Σελίδες για τη μάθηση)$/,
      });
      await expect(ways.getByRole("link")).toHaveText(PAGES.map((one) => one[at + 2] ?? ""));
      await expect(ways.locator("[aria-current=page]")).toHaveText(titles[at] ?? "");
      await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
      await expect(main(page).getByText(NOT_BUILT)).toHaveCount(isBuilt(file) ? 0 : 1);
      await isAccessible(page);
      await fitsIn(page);
      await picture(page, `learn-frame-${file}-${language}`, true);
    }
    // The way is a real one: from the last page back to the first.
    await main(page)
      .getByRole("link", { name: PAGES[0][at + 2] ?? "", exact: true })
      .click();
    await expect(page).toHaveURL(`${origin()}/learn`);
  });

test("a change stands in one line: how it stands, what it does, its kind, whose it is and when", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, `${origin()}/learn/change`, await web.anotherCode());
  const lines = page
    .getByRole("region", { name: "Choose a change" })
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { level: 3 }),
    });
  await expect(lines).toHaveCount(2);
  // The newest stands first. Its state has the words of the terminal, and not the ones of the kernel.
  await expect(lines.nth(0)).toContainText("waits for your yes");
  await expect(lines.nth(0)).toContainText("from a correction of yours");
  await expect(lines.nth(0)).toContainText("A change of instructions or settings");
  await expect(lines.nth(1)).toContainText("not taken");
  await expect(lines.nth(1)).toContainText("no model wrote it");
  await expect(lines.nth(1)).toContainText(String(new Date().getFullYear()));
  await lines.nth(1).getByRole("link", { name: "Κρατά και τον κλάδο" }).click();
  await expect(page).toHaveURL(`${origin()}/learn/change/ch-refused`);
});
