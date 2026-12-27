/**
 * What moves while a page of "Learn" is open (plan H13 "Review flow", M7.4 R2, R4, R7, R12, R16). A question stays the one that the person was
 * asked, whatever happens elsewhere and whatever became of an answer that got lost. And a read that failed is no answer: the page says that it
 * could not read, and never that there is nothing. The kernel and the program are the real ones.
 */
import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { policyId, ruleId } from "../../../packages/cli/src/parts/rules.ts";
import {
  Changes,
  ruleOf,
  SETTING,
  SWITCHES,
  settingOf,
  switchesOf,
} from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import {
  killKernel,
  startKernel,
} from "../../../packages/protocol/test/client/support/real-kernel.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled } from "./support/looks.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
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

/** The first request to this address is done by the kernel, and its answer never comes. Gives the numbers of all commands that were sent. */
async function losesTheFirstAnswer(page: Page, address: RegExp): Promise<string[]> {
  const sent: string[] = [];
  // stands in: a line that breaks after the kernel has done it and before its answer has come.
  await page.route(address, async (route) => {
    if (route.request().method() === "GET") return route.continue();
    if (sent.push(route.request().postDataJSON().command_id) > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  return sent;
}
const region = (page: Page, name: string): Locator => page.getByRole("region", { name });
const nobodyKnows = (page: Page) =>
  expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");

test("an answer that comes late does not say 'off' of a switch that somebody has turned on again meanwhile", async ({
  page,
}) => {
  await opens(page, "/learn/safety");
  await losesTheFirstAnswer(page, /\/api\/v1\/killswitch$/);
  await kill(page)
    .getByRole("button", { name: /^Turn off ?: Adding new parts$/ })
    .click();
  const yes = dialog(page).getByRole("button", { name: "Yes, turn it off" });
  await yes.click();
  await nobodyKnows(page);
  await stage.shop.at.owner.call("guards.set_killswitch", { growth_enabled: true });
  await expect(kill(page)).toContainText("Adding new parts: on", NEXT_LOOK);
  // The kernel gives the answer of the first time: it was off then. The page has read since that it is on.
  await yes.click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(kill(page).getByRole("alert")).toContainText("It has moved again since your answer");
  await expect(kill(page).getByRole("alert")).toContainText("It is on now.");
  await expect(page.getByText("The kernel says: it is off.")).toHaveCount(0);
  // The next press is a new wish, and it counts.
  await kill(page)
    .getByRole("button", { name: /^Turn off ?: Adding new parts$/ })
    .click();
  await yes.click();
  await expect(kill(page).getByRole("status")).toContainText("The kernel says: it is off.");
  expect(await switches()).toMatchObject({ growth_enabled: false });
  await stage.shop.at.owner.call("guards.set_killswitch", { growth_enabled: true });
});

test("a yes whose answer got lost is not called in use when the change was taken back meanwhile", async ({
  page,
}) => {
  await changes.waits("ch-gone", policyId("model-gone"), settingOf(0.7, 3_000));
  await opens(page, "/learn/approve");
  await losesTheFirstAnswer(page, /\/candidates\/ch-gone\/approve$/);
  await entry(page, "ch-gone")
    .getByRole("button", { name: /^Yes, try it/ })
    .click();
  const yes = dialog(page).getByRole("button", { name: "Yes, try it" });
  await yes.click();
  await nobodyKnows(page);
  await changes.takeBack("ch-gone");
  await yes.click();
  const said = entry(page, "ch-gone").getByRole("alert");
  await expect(said).toContainText("The change stands now: taken back.");
  await expect(page.getByText("The kernel has written down your yes.")).toHaveCount(0);
});

test("a yes counts once, also when the kernel was begun again between the lost answer and the next press", async ({
  page,
  context,
}) => {
  await changes.waits("ch-again", policyId("model-again"), settingOf(0.8, 3_000));
  await opens(page, "/learn/approve");
  const sent = await losesTheFirstAnswer(page, /\/candidates\/ch-again\/approve$/);
  await entry(page, "ch-again")
    .getByRole("button", { name: /^Yes, try it/ })
    .click();
  const yes = dialog(page).getByRole("button", { name: "Yes, try it" });
  await yes.click();
  await nobodyKnows(page);
  const before = await changes.story("ch-again");
  // The page asks for nothing meanwhile, so nobody else begins a kernel.
  await context.setOffline(true);
  await killKernel(stage.shop.at.kernel);
  await startKernel(stage.shop.at.home);
  await context.setOffline(false);
  await expect(dialog(page)).toContainText("Try this from now on?");
  await yes.click();
  await expect(entry(page, "ch-again").getByRole("status")).toContainText(
    "The kernel has written down your yes.",
  );
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(await changes.story("ch-again")).toEqual(before);
});

test("the way back stays the question that was asked, after a lost answer and when another window was faster", async ({
  page,
}) => {
  const { owner } = stage.shop.at;
  const { live_sha256 } = await owner.call("store.last_good", {});
  await owner.call("store.keep_good", { live_sha256 });
  await changes.taught("lesson-lost", ruleId("lost"), ruleOf("Γράφε σύντομα."));
  await opens(page, "/learn/safety");
  const sent = await losesTheFirstAnswer(page, /\/api\/v1\/restore$/);
  const back = region(page, "Last good state");
  const go = back.getByRole("button", { name: "Back to the last good state" });
  await go.click();
  const yes = dialog(page).getByRole("button", { name: "Yes, bring it back" });
  await yes.click();
  // It was done, and the page has read that nothing is left to move. The window is still there and says that it does not know.
  await nobodyKnows(page);
  await expect(dialog(page)).toContainText(ruleId("lost"));
  await yes.click();
  await expect(back.getByRole("status")).toContainText("1 part is back");
  expect(sent).toEqual([sent[0], sent[0]]);
  await page.unrouteAll();

  await changes.taught("lesson-faster", ruleId("faster"), ruleOf("Δείξε πρώτα το σχέδιο."));
  await expect(go).toBeVisible(NEXT_LOOK);
  await go.click();
  await expect(dialog(page)).toContainText(ruleId("faster"));
  const { state } = await owner.call("store.last_good", {});
  await owner.call("store.restore_good", {
    command_id: randomUUID(),
    state_id: state?.state_id ?? "",
  });
  await expect(back).toContainText("Everything is as in the last good state.", NEXT_LOOK);
  await yes.click();
  // The yes was about another state of things, so it moves nothing, and the window shows how it stands now.
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(dialog(page)).toContainText("Everything is as in the last good state.");
});

test("the question about taking back stays when another window was faster, and says how the change stands", async ({
  page,
}) => {
  await changes.taught("lesson-both", ruleId("both"), ruleOf("Πες πρώτα το συμπέρασμα."));
  await opens(page, "/learn/change/lesson-both");
  await page.getByRole("button", { name: /^Take back/ }).click();
  await expect(dialog(page)).toContainText("The part was not there before, so it goes away.");
  await changes.takeBack("lesson-both");
  await expect(page.getByRole("main").getByText("taken back").first()).toBeVisible(NEXT_LOOK);
  await expect(dialog(page)).toContainText("The change stands now: taken back.");
  await expect(dialog(page)).not.toContainText("It is not in use yet");
  await dialog(page).getByRole("button", { name: "Yes, take it back" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("status").getByText(/^Taken back\./)).toBeVisible();
});

test("the question of the brake does not vanish when another window has let go, and nothing is claimed that this page has not done", async ({
  page,
}) => {
  const fails = async (name: string) => {
    const { owner } = stage.shop.at;
    for (let number = 1; !(await owner.call("ability.brake", {})).everybody.holds; number += 1) {
      const id = `ch-${name}-${number}`;
      await changes.propose(id, ruleId(`${name}-${number}`), ruleOf(`Κακή ιδέα ${name} ${number}`));
      await changes.decide(id, "reject");
    }
  };
  await fails("first");
  await opens(page, "/learn/safety");
  const brake = region(page, "Brake");
  const letGo = brake.getByRole("button", { name: /^Let it go on/ });
  await letGo.click();
  const yes = dialog(page).getByRole("button", { name: "Yes, let it go on" });
  await stage.shop.at.owner.call("ability.release_brake", { command_id: randomUUID() });
  await expect(brake).toContainText("No model is stopped.", NEXT_LOOK);
  await expect(dialog(page)).toContainText("Let it go on: every model?");
  await yes.click();
  await expect(brake.getByRole("status")).toContainText("It was not stopped any more");
  await expect(dialog(page)).toHaveCount(0);

  await fails("second");
  await expect(letGo).toBeVisible(NEXT_LOOK);
  await losesTheFirstAnswer(page, /\/api\/v1\/brake\/release$/);
  await letGo.click();
  await yes.click();
  await nobodyKnows(page);
  await yes.click();
  await expect(brake.getByRole("status")).toContainText("The kernel says: it may go on");
});

test("why Ring 0 is not sealed is said in the language of the page", async ({ page }) => {
  await opens(page, "/learn/safety");
  await prefers(page.context(), { language: "el" });
  await page.reload();
  const seal = region(page, "Ring 0, ο σφραγισμένος πυρήνας");
  await expect(seal).toContainText("Κανείς δεν το έχει σφραγίσει ακόμη.");
  await expect(seal).not.toContainText("is not sealed");
  await expect(seal.locator("[lang=en]")).toHaveCount(0);
});

test("each page of learning says that evolution waits, and why, as long as it does", async ({
  page,
}) => {
  await opens(page, "/learn");
  const mark = page.getByRole("status").getByText(/^Evolution paused: /);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(mark).toHaveCount(0);
  stage.shop.sensors("busy");
  await expect(mark).toHaveText(
    "Evolution paused: the memory is nearly full, the processors are busy",
    NEXT_LOOK,
  );
  for (const path of [
    "approve",
    "change",
    "refused",
    "gaps",
    "ideas",
    "money",
    "parts",
    "safety",
  ]) {
    await page.goto(new URL(`/learn/${path}`, web.url).href);
    await expect(mark).toBeVisible();
  }
  await prefers(page.context(), { language: "el" });
  await page.reload();
  await expect(
    page.getByRole("main").getByText(/^Η εξέλιξη σε παύση: η μνήμη κοντεύει να γεμίσει/),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await fitsIn(page);
  await isAccessible(page);
  await picture(page, "learn-paused");
  stage.shop.sensors("idle");
  await expect(page.getByText(/^Η εξέλιξη σε παύση/)).toHaveCount(0, NEXT_LOOK);
});
