/**
 * What moves while a page of "Learn" is open (plan H13 "Review flow", M7.4 R2, R4, R7, R12, R16). A question stays the one that the person was
 * asked, whatever happens elsewhere and whatever became of an answer that got lost. And a read that failed is no answer: the page says that it
 * could not read, and never that there is nothing. The kernel and the program are the real ones.
 */
import type { Locator, Page } from "@playwright/test";
import { ruleId } from "../../../packages/cli/src/parts/rules.ts";
import {
  Changes,
  ruleOf,
  SETTING,
  SWITCHES,
  settingOf,
  switchesOf,
} from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled } from "./support/looks.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let changes: Changes;
test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  changes = await Changes.in(shop);
  await changes.waits("ch-read", SETTING, settingOf(0.6, 3_000));
  await changes.propose("ch-worse", SWITCHES, switchesOf({ "read.outline": true }));
  await changes.decide("ch-worse", "reject");
  await changes.taught("lesson-open", ruleId("open"), ruleOf("Ένα βήμα τη φορά."));
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** The page looks again every ten seconds. */
const NEXT_LOOK = { timeout: 30_000 };
const dialog = (page: Page) => page.getByRole("dialog");
const kill = (page: Page): Locator => page.getByRole("region", { name: "Kill switch" });
const switches = () => stage.shop.at.owner.call("guards.killswitch_status", {});
async function opens(page: Page, path: string): Promise<void> {
  await prefers(page.context(), { language: "en" });
  await signIn(page, new URL(path, web.url).href, await web.anotherCode());
  await settled(page);
}
const entry = (page: Page, id: string): Locator =>
  page
    .getByRole("main")
    .locator("li")
    .filter({ has: page.getByRole("heading", { level: 3 }) })
    .filter({ has: page.locator("code", { hasText: new RegExp(`^${id}$`) }) });

test("a lost answer to 'turn it off' leaves the question as it was, and the same press never turns it on", async ({
  page,
}) => {
  await opens(page, "/learn/safety");
  const sent: string[] = [];
  // stands in: a line that breaks after the kernel has done it and before its answer has come.
  await page.route(/\/api\/v1\/killswitch$/, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    if (sent.push(route.request().postDataJSON().command_id) > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  await kill(page)
    .getByRole("button", { name: /^Turn off ?: Adding new parts$/ })
    .click();
  const yes = dialog(page).getByRole("button", { name: "Yes, turn it off" });
  await yes.click();
  await expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");
  // The page behind has read again how it stands. The question is still the one that the person has answered.
  await expect(kill(page)).toContainText("Adding new parts: off");
  await expect(dialog(page)).toContainText("Stop all new parts?");
  await yes.click();
  await expect(kill(page).getByRole("status")).toContainText("The kernel says: it is off.");
  expect(await switches()).toMatchObject({ growth_enabled: false, evolution_enabled: true });
  // The second press asks for the answer of the first one: it is the same command, and the kernel does it once.
  expect(sent).toEqual([sent[0], sent[0]]);
  await stage.shop.at.owner.call("guards.set_killswitch", { growth_enabled: true });
});

test("a question that is open does not turn round when somebody answers it elsewhere", async ({
  page,
}) => {
  await opens(page, "/learn/safety");
  await kill(page)
    .getByRole("button", { name: /^Turn off ?: Changing parts that are there$/ })
    .click();
  await stage.shop.at.owner.call("guards.set_killswitch", { evolution_enabled: false });
  await expect(kill(page)).toContainText("Changing parts that are there: off", NEXT_LOOK);
  await expect(dialog(page)).toContainText("Stop all changes of parts that are there?");
  await dialog(page)
    .getByRole("button", { name: /^Yes, turn it/ })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await switches()).toMatchObject({ evolution_enabled: false });
  await stage.shop.at.owner.call("guards.set_killswitch", { evolution_enabled: true });
});

test("what the tests say is not made up when it cannot be read, and until then there is no yes", async ({
  page,
}) => {
  await opens(page, "/learn");
  // stands in: a server that cannot read the story of a change.
  await page.route(/\/evolve\/candidates\/ch-read$/, (route) => route.abort());
  await page.goto(new URL("/learn/approve", web.url).href);
  const one = entry(page, "ch-read");
  await expect(one.getByRole("alert")).toContainText("This does not work now");
  await expect(one).not.toContainText("The test has not ended.");
  await expect(one).not.toContainText("Nobody has checked yet");
  await expect(one.getByRole("button", { name: /^Yes, try it/ })).toHaveCount(0);
  await page.unrouteAll();
  await one.getByRole("button", { name: "Try again" }).click();
  await expect(one.getByRole("list", { name: "The checks of the gate" })).toBeVisible();
  await expect(one.getByRole("button", { name: /^Yes, try it/ })).toBeVisible();
});

test("test runs that cannot be read are not called missing, and the page does not ask without an end", async ({
  page,
}) => {
  await opens(page, "/learn");
  let asked = 0;
  // stands in: a server that breaks in the middle of a long list of runs.
  await page.route(/\/api\/v1\/arena\/runs\?/, (route) => {
    asked += 1;
    if (new URL(route.request().url()).searchParams.has("cursor")) return route.abort();
    const run = {
      arena_run_id: "run-other",
      candidate_id: null,
      started_utc: "2100-01-01T00:00:00Z",
    };
    return route.fulfill({ json: { ok: true, data: { items: [run], next_cursor: "next" } } });
  });
  await page.goto(new URL("/learn/change/ch-read", web.url).href);
  const numbers = page.getByRole("region", { name: "With it and without it" });
  await expect(numbers.getByRole("alert")).toContainText("This does not work now");
  await expect(numbers).not.toContainText("No test run of this change is written down");
  const before = asked;
  await page.waitForTimeout(3_000);
  expect(asked - before).toBeLessThanOrEqual(1);
  await page.unrouteAll();
  await numbers.getByRole("button", { name: "Try again" }).click();
  await expect(numbers).toContainText("No test run of this change is written down");
});

test("a refused change says its reason with the list itself, also when nothing else can be read", async ({
  page,
}) => {
  await opens(page, "/learn");
  // stands in: a server that cannot read the story of a change.
  await page.route(/\/evolve\/candidates\/ch-worse$/, (route) => route.abort());
  await page.goto(new URL("/learn/refused", web.url).href);
  await expect(entry(page, "ch-worse")).toContainText("Because: για τη σύγκριση");
  await expect(entry(page, "ch-worse")).not.toContainText("The reason is not written down.");
});

test("the page of a change follows it: what was taken back elsewhere has no button any more", async ({
  page,
}) => {
  await opens(page, "/learn/change/lesson-open");
  const take = page.getByRole("button", { name: /^Take back/ });
  await expect(take).toBeVisible();
  await changes.takeBack("lesson-open");
  await expect(page.getByRole("main").getByText("taken back").first()).toBeVisible(NEXT_LOOK);
  await expect(take).toHaveCount(0, NEXT_LOOK);
});
