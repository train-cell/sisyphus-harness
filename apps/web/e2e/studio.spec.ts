/**
 * The frame of the Studio and its first page (plan §14, H13): the four answers of the first screen, the pages at the side, the keys, the
 * palette with the commands of the terminal, and the page of everything that waits. The kernel, the command, the runs and the change of the
 * harness are real. stands in: the replay server, for a real model, which would cost money.
 */

import { randomUUID } from "node:crypto";
import { COMMANDS } from "../../../packages/cli/src/commands.ts";
import { Changes, RULE, ruleOf } from "../../../packages/cli/test/support/changes.ts";
import { bash, needsYes, Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let done = "";
let waits = "";
const GOAL = "Γράψε «δύο» στο a.txt";
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  const changes = await Changes.in(shop);
  await changes.propose("ch-review", RULE, ruleOf("Απάντησε σύντομα."));
  await changes.decide("ch-review", "accept");
  // The next step asks the owner, and nothing goes on before the answer.
  await changes.step("promotion.start_shadow", "ch-review", "pilot");
  await shop.scene([bash("printf 'δύο\\n' >> a.txt", "c1"), says(text("Έτοιμο."))]);
  done = await stage.begins(GOAL, "--mode", "accept-edits", "--check", "grep δύο a.txt");
  const { system } = shop.at;
  await expect
    .poll(async () => (await system.call("run.get", { run_id: done })).state)
    .toBe("succeeded");
  await shop.modelSays([needsYes(), says(text("Έτοιμο."))]);
  waits = await stage.begins("Ask me before you look at the clock", "--check", "true");
  await shop.questionCode();
  web = await stage.web();
});
test.afterAll(() => stage.close());

test.describe("the first page", () => {
  test("answers which project and branch, what it may do, what waits, and what proves the last result", async ({
    page,
  }) => {
    await signIn(page, origin(), await web.anotherCode());
    const content = page.getByRole("main");
    await expect(content.getByRole("heading", { level: 1 })).toHaveText("έργο 1");
    await expect(content.getByText("branch main")).toBeVisible();
    await expect(content.getByText(/^What it may do is chosen for each run/)).toBeVisible();
    const now = page.getByRole("region", { name: "What works or waits" });
    await expect(now.getByText("Waits for your answer")).toBeVisible();
    await expect(now.getByText(/It asks before each change/)).toBeVisible();
    const asks = now.getByRole("listitem").filter({ hasText: "Waits for your answer" });
    await expect(asks.getByRole("link")).toHaveAttribute("href", `/runs/${waits}`);
    const proof = page.getByRole("region", { name: "The last result and what proves it" });
    await expect(proof.getByText(GOAL)).toBeVisible();
    await expect(proof.getByText("1 of 1 checks passed")).toBeVisible();
    await proof.getByRole("link", { name: "See the changes and the checks" }).click();
    await expect(page).toHaveURL(`${origin()}/runs/${done}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GOAL);
  });

  test("names the branch that is there now, also when the person has gone to another one", async ({
    page,
  }) => {
    await signIn(page, origin(), await web.anotherCode());
    const content = page.getByRole("main");
    await expect(content.getByText("branch main")).toBeVisible();
    stage.shop.git("switch", "--quiet", "-c", "other");
    // What the page has read within the last second it does not read again.
    await page.waitForTimeout(1_100);
    // The person comes back from the terminal.
    await page.evaluate(() => dispatchEvent(new Event("visibilitychange")));
    await expect(content.getByText("branch other")).toBeVisible();
    // And from another page.
    await page.getByRole("link", { name: "Files" }).click();
    stage.shop.git("switch", "--quiet", "main");
    await page.waitForTimeout(1_100);
    await page.getByRole("link", { name: "Overview" }).click();
    await expect(content.getByText("branch main")).toBeVisible();
  });
});

test.describe("the pages at the side", () => {
  test("lead to every page and to the newest runs, and say which one is open", async ({ page }) => {
    await signIn(page, origin(), await web.anotherCode());
    const side = page.getByRole("navigation", { name: "Pages of the Studio" });
    await expect(side.locator('[aria-keyshortcuts="Alt+1"]')).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(side.getByRole("link", { name: /^Waits for your answer: Ask me/ })).toBeVisible();
    await expect(side.getByRole("link", { name: /^Review 1 question waits/ })).toBeVisible();
    await side.getByRole("link", { name: /^Review/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
    await expect(page).toHaveTitle(/^Review · /);
    // Whoever hears the page or uses the keys goes on at the new content.
    await expect(page.getByRole("main")).toBeFocused();
    await expect(side.getByRole("link", { name: /^Review/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(side.getByRole("heading", { name: "έργο 1" })).toBeVisible();
    const last = side.getByRole("link", { name: `Done: ${GOAL}` });
    await last.click();
    await expect(page).toHaveURL(`${origin()}/runs/${done}`);
    await expect(last).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
  });

  test("can be made small, and stay so", async ({ page }) => {
    await signIn(page, origin(), await web.anotherCode());
    const side = page.getByRole("complementary", { name: "Menu" });
    const wide = await side.evaluate((one) => one.clientWidth);
    await page.getByRole("button", { name: "Show only the signs" }).click();
    expect(await side.evaluate((one) => one.clientWidth)).toBeLessThan(wide / 2);
    await isAccessible(page);
    await page.reload();
    await expect(page.getByRole("button", { name: "Show the names of the pages" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    // Without the names a link still says where it leads.
    await expect(page.getByRole("link", { name: /^Review/ })).toBeVisible();
  });

  test("stand behind a menu on a narrow window, which gives the focus back", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page, origin(), await web.anotherCode());
    await fitsIn(page);
    const menu = page.getByRole("button", { name: "Menu" });
    await menu.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await isAccessible(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(menu).toBeFocused();
    await menu.click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: /^Review/ })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
    await fitsIn(page);
  });

  test("say when an address leads nowhere", async ({ page }) => {
    await signIn(page, origin(), await web.anotherCode());
    await page.goto(`${origin()}/learn/nothing-of-this`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("There is no such page");
    await isAccessible(page);
    await page.getByRole("link", { name: "Go to the first page" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("έργο 1");
  });
});

test.describe("the keys and the palette", () => {
  test("open the areas and the palette, also on a Greek keyboard", async ({ page }) => {
    await signIn(page, origin(), await web.anotherCode());
    await page.keyboard.press("Alt+Digit2");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
    // The same key gives another letter there, and its place is the same.
    await page.evaluate(() =>
      dispatchEvent(
        new KeyboardEvent("keydown", { key: "κ", code: "KeyK", ctrlKey: true, cancelable: true }),
      ),
    );
    const field = page.getByRole("combobox", { name: "Page, run or command" });
    await expect(field).toBeFocused();
    // The window over the page is answered first.
    await page.keyboard.press("Alt+Digit1");
    await expect(field).toBeFocused();
    await isAccessible(page);
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await page.keyboard.press("Alt+Digit1");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("έργο 1");
  });

  test("find a page in both languages, a run by its words, and do what is chosen", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await signIn(page, origin(), await web.anotherCode());
    const open = page.getByRole("button", { name: /^Βρες ή κάνε κάτι/ });
    const field = page.getByRole("combobox");
    await open.click();
    await field.fill("εγκριση");
    await expect(page.getByRole("option").first()).toHaveText(/^Έγκριση/);
    await field.fill("review");
    await expect(page.getByRole("option").first()).toHaveText(/^Έγκριση/);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Έγκριση");
    await open.click();
    await field.fill("γραψε ΔΥΟ");
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${origin()}/runs/${done}`);
    await open.click();
    await field.fill("τίποτα τέτοιο");
    await expect(page.getByText("Τίποτα δεν έχει αυτό το όνομα.")).toBeVisible();
    await field.fill("χρωματα");
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("open what was typed, however soon Enter follows the last letter", async ({ page }) => {
    await signIn(page, origin(), await web.anotherCode());
    await page.getByRole("button", { name: /^Find or do/ }).click();
    const field = page.getByRole("combobox");
    await field.fill("Studio");
    await field.fill("");
    // The letters and the key come one right behind the other, sooner than the browser draws the page.
    await field.evaluate(async (input: HTMLInputElement) => {
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
      set?.call(input, "review");
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await Promise.resolve();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
  });

  test("have every command of the terminal, and copy the line of one that has no page", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: origin() });
    await signIn(page, origin(), await web.anotherCode());
    await page.getByRole("button", { name: /^Find or do/ }).click();
    const field = page.getByRole("combobox");
    for (const { name, isHidden } of COMMANDS) {
      await field.fill(name);
      const found = page.getByRole("option", { name: new RegExp(`^\\S+ ${name}(?: |$)`) });
      if (isHidden === true) await expect(found).toHaveCount(0);
      else await expect(found.first()).toBeVisible();
    }
    await field.fill("bench hardware");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Copied:" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/ bench hardware$/);
    // `approve` has a page of its own, so nothing is copied.
    await field.fill("approve");
    await page.getByRole("option", { name: /^\S+ approve ID / }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review");
  });
});

test.describe("everything that waits", () => {
  test("stands in one list, the larger consequence first, and leads to its evidence", async ({
    page,
  }) => {
    await signIn(page, origin(), await web.anotherCode());
    await page.goto(`${origin()}/review`);
    const list = page.getByRole("region", { name: "Waiting for your decision" });
    const entries = list.getByRole("listitem");
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText("A command");
    await expect(entries.nth(0)).toContainText("date");
    await expect(entries.nth(0)).toContainText(/Holds until .+ left\)/);
    await expect(entries.nth(1)).toContainText("A change of instructions or settings");
    // A change of the harness has a page of its own, where all that a yes needs stands.
    await expect(
      entries.nth(1).getByRole("link", { name: /^Look at it and decide/ }),
    ).toHaveAttribute("href", "/learn/change/ch-review");
    await isAccessible(page);
    // The palette says the same of this run, and not that it works.
    await page.getByRole("button", { name: /^Find or do/ }).click();
    await page.getByRole("combobox").fill(waits);
    await expect(page.getByRole("option")).toContainText("Waits for your answer");
    await page.keyboard.press("Escape");
    await entries
      .nth(0)
      .getByRole("link", { name: /^Look at it and decide/ })
      .click();
    await expect(page).toHaveURL(`${origin()}/runs/${waits}`);
    await expect(page.getByRole("button", { name: "Allow once" })).toBeVisible();
  });
});

test.describe("the look", () => {
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
  ] as const)
    for (const [theme, language] of [
      ["dark", "el"],
      ["light", "en"],
    ] as const)
      test(`stands in ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        const name = (view: string) => `studio-${width}-${theme}-${language}-${view}`;
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await signIn(page, origin(), await web.anotherCode());
        await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("1-start"), true);
        await page.goto(`${origin()}/review`);
        await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(2);
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("2-review"), true);
        await page.keyboard.press("Control+KeyK");
        await expect(page.getByRole("option").first()).toBeVisible();
        await picture(page, name("3-palette"));
        await page.keyboard.press("Escape");
        if (width < 1024) {
          await page.getByRole("button", { name: /^(?:Menu|Μενού)$/ }).click();
          await picture(page, name("4-menu"));
        }
      });
});

for (const language of ["el", "en"])
  test(`no page of the Studio needs scrolling to the side with 320 pixels and large letters, ${language}`, async ({
    page,
    context,
  }) => {
    await prefers(context, { language });
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page, origin(), await web.anotherCode());
    for (const [path, shown] of [
      ["/", GOAL],
      ["/work/files#file=a.txt", "δύο"],
      [`/work/split#run=${waits}`, "128k tokens"],
      ["/review", "shell: date"],
    ] as const) {
      await page.goto(`${origin()}${path}`);
      await expect(page.getByRole("main").getByText(shown).first()).toBeVisible();
      for (const size of ["100%", "200%"]) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value;
        }, size);
        await fitsIn(page);
        await isAccessible(page);
      }
    }
  });

test("a change that went out as a question stands once in the list, and also when only its question has come", async ({
  page,
}) => {
  await signIn(page, origin(), await web.anotherCode());
  const wish = { command_id: randomUUID(), candidate_id: "ch-review" };
  await stage.shop.at.system.call("promotion.ask_owner", wish);
  const entries = page
    .getByRole("region", { name: "Waiting for your decision" })
    .getByRole("listitem");
  await page.goto(`${origin()}/review`);
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(1)).toContainText("A change of instructions or settings");
  const evidence = page.locator('a[href="/learn/change/ch-review"]');
  await expect(entries.nth(1).locator(evidence)).toBeVisible();

  // stands in: a line to the server that breaks, for this one list.
  await page.route(/\/api\/v1\/evolve\/queue/, (route) => route.abort());
  await page.reload();
  await expect(page.getByText("The changes of the harness did not come")).toBeVisible();
  await expect(entries).toHaveCount(2);
  const change = entries.filter({ hasText: "A change of the harness" });
  await expect(change).toContainText(RULE);
  await expect(change.locator(evidence)).toBeVisible();
  await isAccessible(page);
});
