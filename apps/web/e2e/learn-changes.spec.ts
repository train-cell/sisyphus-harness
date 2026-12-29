/**
 * "What changed" (plan §10.1, §10.4, §10.5, H13 "Learn"): what the harness changed in itself, why, what it promised and what came, and the
 * one button that takes it back. Everything goes through the real command, the real kernel and the real store.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import {
  Changes,
  RULE,
  ruleOf,
  SETTING,
  SWITCHES,
  settingOf,
  switchesOf,
} from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let changes: Changes;
const FIRST = "Απάντα πάντα στα ελληνικά.";
const SECOND = "Γράφε τις ημερομηνίες ολόκληρες.";
const THIRD = "Μην αλλάζεις το CHANGELOG.";

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  changes = await Changes.in(shop);
  // It has passed the gate, was tried in real conversations and is in use.
  await changes.tried("ch-setting", SETTING, settingOf(0.6, 3_000));
  // The gate has refused this one, so nothing of the harness is different by it.
  await changes.propose("ch-refused", SWITCHES, switchesOf({ "read.outline": true }));
  await changes.decide("ch-refused", "reject");
  await changes.taught("lesson-first", RULE, ruleOf(FIRST));
  await changes.taught("lesson-second", RULE, ruleOf(FIRST, SECOND));
  web = await stage.web();
});
test.afterAll(() => stage.close());

const address = () => new URL("/learn", web.url).href;
const live = () => readFileSync(changes.liveFile(RULE, "RULE.md"), "utf8");
/** A person writes into the file that the harness has made. */
const edit = (body: string) => {
  const file = changes.liveFile(RULE, "RULE.md");
  chmodSync(file, 0o644);
  writeFileSync(file, body);
};

async function opens(page: Page): Promise<void> {
  await signIn(page, address(), await web.anotherCode());
  await settled(page);
}
/** The entry of a change, by its short name. */
const entry = (page: Page, id: string): Locator =>
  page
    .getByRole("main")
    .locator("li")
    .filter({ has: page.getByRole("heading", { level: 3 }) })
    .filter({ has: page.locator("code", { hasText: new RegExp(`^${id}$`) }) });
const dialog = (page: Page) => page.getByRole("dialog");
const TAKE = { name: /^Take back/ } as const;
const YES = { name: "Yes, take it back" } as const;

test.describe("what the harness changed", () => {
  test("stands newest first, with its reason, its promise and what came of it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page);
    const names = page.getByRole("main").getByRole("heading", { level: 3 });
    await expect(names).toHaveCount(3);
    await expect(page.getByRole("main").locator("li code")).toHaveText([
      "lesson-second",
      "lesson-first",
      "ch-setting",
    ]);
    // A change that the gate has refused did not change anything. It has a page of its own, and this one says how to get there.
    await expect(entry(page, "ch-refused")).toHaveCount(0);
    const list = page.getByRole("region", { name: "What the harness changed in itself" });
    await expect(list.getByRole("link", { name: "Refused" })).toBeVisible();

    const setting = entry(page, "ch-setting");
    await expect(setting).toContainText("in use");
    await expect(setting).toContainText("Χάνει τον κλάδο μετά τη σύμπτυξη");
    await expect(setting).toContainText("repairs 1 example");
    // The kernel writes down what came: the gate had its word, and no number of it was a price.
    const table = setting.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveText(["Tokens", "Money", "Minutes"]);
    /** The numbers of one row as a person sees them. The name of a measure stands beside its number only in a narrow window. */
    const shows = (name: string, ...numbers: readonly string[]) =>
      expect(
        table
          .getByRole("row")
          .filter({ has: page.getByRole("rowheader", { name }) })
          .getByRole("cell"),
      ).toHaveText([...numbers], { useInnerText: true });
    // Three measures side by side. Nobody adds them, and what nobody has measured is no zero.
    await shows("Promised for 30 days", "123,000", "Not measured", "2.5");
    // Conversations were measured, and the difference can still be luck. The minutes nobody has measured. Neither of them is a zero.
    await shows("Saved so far", "nothing certain yet", "nothing certain yet", "Not measured");
    await shows("Trying it out has cost", "120,000", "Not measured", "0.5");
    await expect(page.getByRole("main")).toContainText("They are never added up.");
    await isAccessible(page);
  });

  test("says what a change has saved in tokens and in money, and says at least when a request had no price", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    let isCostKnown = true;
    // stands in: the count of the kernel after so many conversations that the difference is no luck. Everything else of the answer is its own.
    await page.route(/\/api\/v1\/evolve\/economics/, async (route) => {
      const answer = await route.fetch();
      const said = await answer.json();
      const mine = said.data.accounts.filter(({ candidate_id }: { candidate_id: string | null }) =>
        candidate_id?.includes("ch-setting"),
      );
      expect(mine).toHaveLength(1);
      mine[0].saving = {
        each: { tokens: 1_500, cost_usd: 0.05, sessions_old: 40, sessions_new: 40 },
        tasks: 30,
        saved: { tokens: 45_000, cost_usd: 1.5, is_cost_known: isCostKnown },
      };
      await route.fulfill({ response: answer, json: said });
    });
    await opens(page);
    const saved = () =>
      entry(page, "ch-setting")
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name: "Saved so far" }) })
        .getByRole("cell");
    await expect(saved()).toHaveText(["45,000", "$1.50", "Not measured"], { useInnerText: true });
    isCostKnown = false;
    await page.reload();
    await settled(page);
    await expect(saved()).toHaveText(["45,000", "at least $1.50", "Not measured"], {
      useInnerText: true,
    });
  });

  test("an address that the browser opens again shows the same, and Greek has all of its words", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await opens(page);
    await page.reload();
    await settled(page);
    await expect(entry(page, "ch-setting")).toContainText("σε χρήση");
    await expect(entry(page, "ch-setting")).toContainText("Δεν μετρήθηκε");
    await expect(entry(page, "lesson-first")).toContainText("από δική σου διόρθωση");
  });
});

standsInEveryLook(
  "learn-changes",
  () => web,
  "/learn",
  async (page, look) => {
    await entry(page, "lesson-first")
      .getByRole("button", { name: /^(?:Take back|Αναίρεση)/ })
      .click();
    await expect(dialog(page).getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
    await look("2-question");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  },
);

test.describe("taking a change back", () => {
  test("says first what goes with it, and leaves everything when the person says no", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page);
    // With the keys alone: to the button, into the window, and out of it again.
    await entry(page, "lesson-first").getByRole("button", TAKE).focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toContainText("These came after it and go with it:");
    await expect(dialog(page)).toContainText("lesson-second");
    await expect(dialog(page)).toContainText("The part was not there before, so it goes away.");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(entry(page, "lesson-first").getByRole("button", TAKE)).toBeFocused();
    expect(live()).toContain(SECOND);
  });

  test("a change that came after the look stops it, and the window then names that one too", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page);
    await entry(page, "lesson-second").getByRole("button", TAKE).click();
    await expect(dialog(page)).not.toContainText("go with it");
    await changes.taught("lesson-third", RULE, ruleOf(FIRST, SECOND, THIRD));
    await dialog(page).getByRole("button", YES).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Nothing was changed");
    await expect(dialog(page)).toContainText("lesson-third");
    expect(live()).toContain(THIRD);
    expect((await changes.story("lesson-second")).status).toBe("promoted");
    // Now the person has seen it, so the same button takes both.
    await dialog(page).getByRole("button", YES).click();
    await expect(entry(page, "lesson-second").getByRole("status")).toContainText("Taken back");
    await expect(entry(page, "lesson-second")).toContainText("taken back");
    // Each one says why it went.
    await expect(entry(page, "lesson-third")).toContainText(
      "taken back together with lesson-second",
    );
    expect((await changes.story("lesson-third")).status).toBe("rolled_back");
    expect(live()).toContain(FIRST);
    expect(live()).not.toContain(SECOND);
  });

  test("files that a person has edited are shown in both versions, and nothing is written over them", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    edit("Δικές μου λέξεις.\n");
    await opens(page);
    await entry(page, "lesson-first").getByRole("button", TAKE).click();
    await expect(dialog(page)).toContainText("Somebody has edited these files by hand");
    const both = dialog(page).getByRole("table", { name: /RULE\.md/ });
    await expect(both).toContainText(FIRST);
    await expect(both).toContainText("Δικές μου λέξεις.");
    // Without the choice of the person the button does nothing at all.
    await expect(dialog(page).getByRole("button", YES)).toHaveAttribute("aria-disabled", "true");
    await isAccessible(page);
    await picture(page, "learn-changes-edited", true);
    // Edited once more, after the look: these words nobody has seen, so they stay.
    await dialog(page)
      .getByRole("checkbox", { name: /Put my edits aside/ })
      .check();
    edit("Κι άλλες δικές μου λέξεις.\n");
    await dialog(page).getByRole("button", YES).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Nothing was changed");
    expect(live()).toBe("Κι άλλες δικές μου λέξεις.\n");
    await expect(both).toContainText("Κι άλλες δικές μου λέξεις.");

    await dialog(page)
      .getByRole("checkbox", { name: /Put my edits aside/ })
      .check();
    await dialog(page).getByRole("button", YES).click();
    const said = entry(page, "lesson-first").getByRole("status");
    await expect(said).toContainText("Taken back");
    const [copy = ""] =
      /store\/artifacts\/\S+\/drift\/[0-9a-f]{64}/.exec(await said.innerText()) ?? [];
    const kept = join(stage.shop.env.APP_HOME ?? "", copy, "RULE.md");
    expect(readFileSync(kept, "utf8")).toBe("Κι άλλες δικές μου λέξεις.\n");
    expect(existsSync(changes.liveFile(RULE, "RULE.md"))).toBe(false);
  });

  test("a lost answer is no success and no failure, and pressing again does it only once", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page);
    await entry(page, "ch-setting").getByRole("button", TAKE).click();
    let asked = 0;
    // stands in: a line that breaks after the server has heard the wish and before its answer has come.
    await page.route(/\/evolve\/rollback\//, async (route) => {
      asked += 1;
      if (asked > 1) return route.continue();
      await route.fetch();
      return route.abort();
    });
    const yes = dialog(page).getByRole("button", YES);
    await yes.dblclick();
    await expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");
    await expect(page.getByText(/Taken back\./)).toHaveCount(0);
    expect(asked).toBe(1);
    await yes.click();
    await expect(entry(page, "ch-setting").getByRole("status")).toContainText("Taken back");
    expect((await changes.story("ch-setting")).reason).toBe("OWNER_UNDO");
    // What is over cannot be taken back again.
    await expect(entry(page, "ch-setting").getByRole("button", TAKE)).toHaveCount(0);
  });
});
