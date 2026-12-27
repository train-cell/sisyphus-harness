/**
 * "Safety and limits" (plan §14, Appendix J3 and J4, H13 "Trust", rows R12 to R15): what the harness may do to itself and who stops it. A
 * real kernel, a model that was really measured, and changes that have really failed. The switch for automatic use is turned on only in a
 * small sealed checkout of its own.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { RULE, ruleOf } from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { GOOD, LATER, Limits, MEASURED_MS } from "./support/limits.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const part = (page: Page, name: string): Locator => page.getByRole("region", { name });
const dialog = (page: Page) => page.getByRole("dialog");
async function opens(page: Page, web: Web, path = "/learn/safety"): Promise<void> {
  await signIn(page, new URL(path, web.url).href, await web.anotherCode());
  await settled(page);
}

test.describe("in the checkout of this program, which nobody has sealed", () => {
  let limits: Limits;
  test.beforeAll(async () => {
    test.setTimeout(MEASURED_MS);
    limits = await Limits.open("6f".repeat(32));
  });
  test.afterAll(() => limits.close());

  standsInEveryLook(
    "learn-safety",
    () => limits.web,
    "/learn/safety",
    async (page, look) => {
      await page
        .getByRole("button", { name: /Back to the last good state|Πίσω στην τελευταία/ })
        .click();
      await look("2-question");
      await page.keyboard.press("Escape");
    },
  );

  test("Ring 0 is not sealed, so the switch for harmless changes cannot be turned on, and the page says why", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page, limits.web);
    await expect(part(page, "Ring 0, the sealed core")).toContainText("Not sealed");
    const auto = part(page, "Harmless changes without your yes");
    await expect(auto).toContainText("off: every change asks you");
    await expect(auto).toContainText("It cannot be turned on while Ring 0 is not sealed");
    await expect(auto.getByRole("button")).toHaveCount(0);
    // The overview of the settings has the same switch with the same rule.
    await page.goto(new URL("/settings", limits.web.url).href);
    await expect(page.getByText("It cannot be turned on while Ring 0 is not sealed")).toBeVisible();
    await expect(page.getByRole("switch", { name: /Automatic|Harmless/ })).toHaveCount(0);
  });

  test("the limits of the computer, and the level of the model with its evidence and its age, stand there", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page, limits.web);
    const computer = part(page, "What this computer may carry");
    await expect(computer.getByRole("row", { name: /^Tasks \d+ \d+$/ })).toBeVisible();
    await expect(computer).toContainText("Nobody has measured this computer yet");
    const levels = part(page, "What each model may change");
    await expect(levels).toContainText("here/weak:1b");
    // Its last changes have failed, so its exercises give it nothing now.
    await expect(levels).toContainText("0: it may change nothing in the harness");
    await expect(levels).toContainText("It was stopped, because its last changes failed.");
    // What they showed is still there, and that it does not count now.
    await expect(levels).toContainText("It does not count now.");
    const evidence = levels.getByRole("table", { name: /weak:1b/ });
    await expect(
      evidence.getByRole("row", { name: /^small changes of the harness 12 12$/ }),
    ).toBeVisible();
    await expect(evidence.getByRole("row", { name: /^changes of its code 0 3$/ })).toBeVisible();
    await expect(levels).toContainText(/Measured(?:\d+ min )?[\d.]+ s ago \(/);
  });

  test("the brake says whom it holds and why, and only the kernel's word lets it go on", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page, limits.web);
    const brake = part(page, "Brake");
    await expect(brake).toContainText("Stopped after 3 bad changes: here/weak:1b");
    await expect(brake.getByRole("link", { name: "ch-bad3" })).toHaveAttribute(
      "href",
      "/learn/change/ch-bad3",
    );
    await brake.getByRole("button", { name: /^Let it go on/ }).click();
    await expect(dialog(page)).toContainText("the 3 that failed count no more for the brake");
    await expect(dialog(page)).toContainText("None of the failed changes comes back.");
    await dialog(page).getByRole("button", { name: "Yes, let it go on" }).dblclick();
    await expect(brake.getByRole("status")).toContainText("The kernel says: it may go on");
    await expect(brake).toContainText("No model is stopped.");
    const { models } = await limits.shop.at.owner.call("ability.brake", {});
    expect(models.filter(({ row }) => row.holds)).toEqual([]);
    // Now its exercises count again, with what they prove at least.
    const levels = part(page, "What each model may change");
    await expect(levels).toContainText(
      "1: small changes, for example a skill, a rule or a setting",
    );
    const evidence = levels.getByRole("table", { name: /weak:1b/ });
    await expect(
      evidence.getByRole("row", { name: /^small changes of the harness 12 12 75%$/ }),
    ).toBeVisible();
    await expect(evidence.getByRole("row", { name: /^changes of its code 0 3 0%$/ })).toBeVisible();
  });

  test("each part of the kill switch says what it stops, and is off when the kernel says so", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page, limits.web);
    const kill = part(page, "Kill switch");
    const status = () => limits.shop.at.owner.call("guards.killswitch_status", {});
    const { promise: goesOn, resolve: letGo } = Promise.withResolvers<void>();
    // stands in: a kernel that takes its time.
    await page.route(/\/api\/v1\/killswitch$/, async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      await goesOn;
      return route.continue();
    });
    // With the keyboard alone.
    await kill.getByRole("button", { name: /^Turn off ?: Adding new parts$/ }).press("Enter");
    await expect(dialog(page)).toContainText("No new part goes on.");
    await dialog(page).getByRole("button", { name: "Yes, turn it off" }).press("Enter");
    await expect(kill).toContainText("Adding new parts: on");
    expect((await status()).growth_enabled).toBe(true);
    letGo();
    await expect(kill.getByRole("status")).toContainText("The kernel says: it is off.");
    await expect(kill).toContainText("Adding new parts: off");
    const after = await status();
    // Only this part: the other one stays as it is.
    expect([after.growth_enabled, after.evolution_enabled]).toEqual([false, true]);
  });

  test("the last good state is shown with all that moves, and comes back in one step while the kill switch is off", async ({
    page,
    context,
  }) => {
    await limits.shop.at.owner.call("guards.set_killswitch", { evolution_enabled: false });
    await prefers(context, { language: "en" });
    await opens(page, limits.web);
    const back = part(page, "Last good state");
    await expect(back).toContainText("you have kept it");
    await expect(back).toContainText("1 change has come into use since.");
    await back.getByRole("button", { name: "Back to the last good state" }).click();
    await expect(dialog(page)).toContainText("These parts move, and nothing else.");
    await expect(dialog(page)).toContainText(RULE);
    await isAccessible(page);
    // Another change comes into use after the look, so the answer to this question does not count.
    await limits.shop.at.owner.call("guards.set_killswitch", { evolution_enabled: true });
    await limits.changes.taught("lesson-last", RULE, ruleOf(GOOD, LATER, "Χωρίς emoji."));
    await limits.shop.at.owner.call("guards.set_killswitch", { evolution_enabled: false });
    await dialog(page).getByRole("button", { name: "Yes, bring it back" }).click();
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    expect(await limits.status("lesson-last")).toBe("promoted");
    // Now the window shows how it stands, and the same button takes both.
    await dialog(page).getByRole("button", { name: "Yes, bring it back" }).click();
    await expect(back.getByRole("status")).toContainText("1 part is back");
    expect([await limits.status("lesson-later"), await limits.status("lesson-last")]).toEqual([
      "rolled_back",
      "rolled_back",
    ]);
    await expect(back).toContainText("Everything is as in the last good state.");
  });
});

test.describe("in a small sealed checkout of its own", () => {
  let stage: Stage;
  let web: Web;
  let checkout: string;
  test.beforeAll(async () => {
    test.setTimeout(300_000);
    const shop = await Workshop.open({ isSealed: true });
    checkout = join(shop.at.home, "..", "checkout");
    stage = Stage.in(shop);
    await shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());
  const status = async () =>
    (await stage.shop.at.owner.call("guards.killswitch_status", {})).autopromote;

  test("harmless changes come in without a yes only after the person has typed that they allow it", async ({
    page,
    context,
    browser,
  }) => {
    await prefers(context, { language: "en" });
    await opens(page, web);
    await expect(part(page, "Ring 0, the sealed core")).toContainText("Sealed");
    const auto = part(page, "Harmless changes without your yes");
    await auto.getByRole("button", { name: "Turn on" }).click();
    await expect(dialog(page)).toContainText("the code of the harness still ask you");
    const yes = dialog(page).getByRole("button", { name: "Turn on" });
    const field = dialog(page).getByLabel("To confirm, type: without my yes");
    await expect(yes).toHaveAttribute("aria-disabled", "true");
    // Neither a press nor Enter does anything before the words stand there.
    await yes.click({ force: true });
    await field.fill("without my ye");
    await field.press("Enter");
    expect(await status()).toMatchObject({ switched_on: false });
    await isAccessible(page);
    await picture(page, "learn-safety-typed", true);
    await field.fill("Without my yes ");
    await field.press("Enter");
    await expect(auto.getByRole("status")).toContainText("The kernel says: it is on.");
    expect(await status()).toMatchObject({ switched_on: true, may_promote: true });
    await page.reload();
    await expect(auto).toContainText("on: harmless changes come into use without your yes");

    // Another window sees the same, and Greek asks for its own words.
    const greek = await browser.newContext();
    await prefers(greek, { language: "el" });
    const second = await greek.newPage();
    await opens(second, web);
    await second.getByRole("button", { name: "Κλείσιμο", exact: true }).last().click();
    // Off needs no word: it only takes something away.
    await expect(dialog(second).getByRole("textbox")).toHaveCount(0);
    await dialog(second).getByRole("button", { name: "Κλείσιμο" }).click();
    await expect(second.getByText("Ο πυρήνας λέει: είναι κλειστό.")).toBeVisible();
    expect(await status()).toMatchObject({ switched_on: false });
    await second.getByRole("button", { name: "Άνοιγμα", exact: true }).last().click();
    await dialog(second)
      .getByLabel("Για επιβεβαίωση γράψε: χωρίς το ναι μου")
      .fill("χωρίς το ναι μου");
    await dialog(second).getByRole("button", { name: "Άνοιγμα" }).click();
    await expect(second.getByText("Ο πυρήνας λέει: είναι ανοιχτό.")).toBeVisible();
    await greek.close();
  });

  test("a lost answer to 'turn it on' leaves the question as it was, and the same press never turns it off", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("guards.set_autopromote", { enabled: false });
    await prefers(context, { language: "en" });
    await opens(page, web);
    let sent = 0;
    // stands in: a line that breaks after the kernel has done it and before its answer has come.
    await page.route(/\/api\/v1\/autopromote$/, async (route) => {
      if (route.request().method() !== "PUT" || ++sent > 1) return route.continue();
      await route.fetch();
      return route.abort();
    });
    const auto = part(page, "Harmless changes without your yes");
    await auto.getByRole("button", { name: "Turn on" }).click();
    await dialog(page).getByRole("textbox").fill("without my yes");
    const yes = dialog(page).getByRole("button", { name: "Turn on" });
    await yes.click();
    await expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");
    await expect(auto).toContainText("on: harmless changes come into use without your yes");
    await expect(dialog(page)).toContainText("Let harmless changes in without your yes?");
    await yes.click();
    await expect(auto.getByRole("status")).toContainText("The kernel says: it is on.");
    expect(await status()).toMatchObject({ switched_on: true });
  });

  test("an answer that comes late does not say 'on' of a switch that somebody has turned off again meanwhile", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("guards.set_autopromote", { enabled: false });
    await prefers(context, { language: "en" });
    await opens(page, web);
    let sent = 0;
    // stands in: a line that breaks after the kernel has done it and before its answer has come.
    await page.route(/\/api\/v1\/autopromote$/, async (route) => {
      if (route.request().method() !== "PUT" || ++sent > 1) return route.continue();
      await route.fetch();
      return route.abort();
    });
    const auto = part(page, "Harmless changes without your yes");
    await auto.getByRole("button", { name: "Turn on" }).click();
    await dialog(page).getByRole("textbox").fill("without my yes");
    const yes = dialog(page).getByRole("button", { name: "Turn on" });
    await yes.click();
    await expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");
    await stage.shop.at.owner.call("guards.set_autopromote", { enabled: false });
    await expect(auto).toContainText("off: every change asks you", { timeout: 30_000 });
    await yes.click();
    await expect(auto.getByRole("alert")).toContainText("It has moved again since your answer");
    await expect(auto.getByRole("alert")).toContainText("It is off now.");
    await expect(page.getByText("The kernel says: it is on.")).toHaveCount(0);
    expect(await status()).toMatchObject({ switched_on: false });
  });

  test("a seal that breaks takes it away at once, and a yes that comes after that is refused", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("guards.set_autopromote", { enabled: false });
    await prefers(context, { language: "en" });
    await opens(page, web, "/settings");
    const auto = page.getByRole("main");
    await auto
      .getByRole("button", { name: /^Turn on/ })
      .last()
      .click();
    await dialog(page).getByRole("textbox").fill("without my yes");
    // Somebody changes a file of the core while the window is open.
    appendFileSync(join(checkout, "Cargo.lock"), "# changed\n");
    await dialog(page).getByRole("button", { name: "Turn on" }).click();
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    await expect(page.getByText("The kernel says: it is on.")).toHaveCount(0);
    expect(await status()).toMatchObject({ switched_on: false });
    await page.goto(new URL("/learn/safety", web.url).href);
    await expect(part(page, "Ring 0, the sealed core")).toContainText("Not sealed");
    await expect(part(page, "Harmless changes without your yes")).toContainText(
      "It cannot be turned on while Ring 0 is not sealed",
    );
    // The reason names the file, in the language of the page.
    await prefers(context, { language: "el" });
    await page.reload();
    const seal = part(page, "Ring 0, ο σφραγισμένος πυρήνας");
    await expect(seal).toContainText("Άλλαξε ένα αρχείο: Cargo.lock");
    await expect(seal.locator("[lang=en]")).toHaveCount(0);
  });
});
