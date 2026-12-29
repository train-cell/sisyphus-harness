/**
 * /learn/money while a month has cost more than it saved (plan §10.5, M7.4 R10): why no experiment begins, what that month has cost, and the
 * button that ends the pause. The kernel is real and has its own clock, which goes on by a month. The page says that the pause is over when
 * the kernel has said so, and then a trial really begins.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { Changes, ruleOf } from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const DAY = 24 * 60 * 60 * 1_000;
const folder = mkdtempSync(join(tmpdir(), "learn-go-on-"));
const clock = join(folder, "clock");
const pass = (days: number) => writeFileSync(clock, String(days * DAY));

let shop: Workshop;
let changes: Changes;
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  pass(0);
  process.env.HARNESS_CLOCK = clock;
  shop = await Workshop.open();
  changes = await Changes.in(shop);
  await changes.spends("run-compare", 300);
  pass(31);
  // The harness asks for its next trial, and the kernel judges the month.
  await expect(trial()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
  stage = Stage.in(shop);
  web = await stage.web();
});
test.afterAll(async () => {
  await stage.close();
  delete process.env.HARNESS_CLOCK;
  rmSync(folder, { recursive: true, force: true });
});

/** A trial that the harness begins by itself. */
const trial = () => changes.propose("cand-next", "rule.next", ruleOf("Επόμενο"));
const pauseNow = async () => (await shop.at.owner.call("promotion.accounts", { limit: 1 })).pause;
const goOn = (page: Page) => page.getByRole("button", { name: /^(?:Go on|Συνέχισε)$/ });

standsInEveryLook(
  "learn-go-on",
  () => web,
  "/learn/money",
  async (page, look) => {
    await goOn(page).click();
    await look("2-question");
    await page.keyboard.press("Escape");
  },
);

test("the pause of a month that has cost more than it saved ends with the word of the person, and only then does the page say so", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, new URL("/learn/money", web.url).href, await web.anotherCode());
  await settled(page);
  const experiments = page.getByRole("region", { name: "Automatic experiments" });
  await expect(experiments).toContainText("No new trial begins by itself");
  await expect(experiments).toContainText("300 tokens · price not known");
  await expect(experiments).toContainText("300 tokens more spent than saved");
  await expect(experiments).toContainText("Until then no experiment begins by itself.");
  await expect(experiments).not.toContainText("No automatic experiment waits.");
  await expect(page.getByText(/the pause of the month ends with: \S+ evolve go-on/)).toBeVisible();

  // The question says what the yes means. The first press does nothing yet.
  await goOn(page).focus();
  await page.keyboard.press("Enter");
  const question = page.getByRole("dialog", { name: "Let the harness begin experiments again?" });
  await expect(question).toContainText("What they have cost until now does not count any more.");
  await expect(question).toContainText(
    "The limits, the brake and the kill switch stay as they are.",
  );
  expect(await pauseNow()).not.toBeNull();

  // The yes is on its way: nothing is said to be over before the kernel has answered.
  let arrives = () => {};
  const isHeld = new Promise<void>((done) => {
    arrives = done;
  });
  // stands in: a kernel that takes its time.
  await page.route("**/api/v1/evolve/go-on", async (route) => {
    await isHeld;
    await route.continue();
  });
  const yes = question.getByRole("button", { name: "Yes, go on" });
  await yes.focus();
  await page.keyboard.press("Enter");
  await expect(yes).toHaveCount(0);
  await expect(page.getByText(/may try again|pause is over/)).toHaveCount(0);
  expect(await pauseNow()).not.toBeNull();
  arrives();

  await expect(experiments.getByRole("status")).toHaveText(
    "The harness may try again. What it has spent until now does not count any more.",
  );
  await expect(goOn(page)).toHaveCount(0);
  await expect(page.getByText(/evolve go-on/)).toHaveCount(0);
  expect(await pauseNow()).toBeNull();
  await trial();

  await page.reload();
  await settled(page);
  await expect(experiments).toContainText("No automatic experiment waits.");
});

test("the question about the pause does not vanish when another window has ended it", async ({
  page,
  context,
}) => {
  await changes.spends("run-second", 300);
  pass(62);
  const next = () => changes.propose("cand-later", "rule.later", ruleOf("Μεθεπόμενο"));
  await expect(next()).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
  await prefers(context, { language: "en" });
  await signIn(page, new URL("/learn/money", web.url).href, await web.anotherCode());
  await settled(page);
  const experiments = page.getByRole("region", { name: "Automatic experiments" });
  await goOn(page).click();
  const question = page.getByRole("dialog", { name: "Let the harness begin experiments again?" });
  await shop.at.owner.call("promotion.go_on", { command_id: "another-window-0001" });
  // The page looks again by itself, and nothing is paused any more.
  await expect(page.getByText(/evolve go-on/)).toHaveCount(0, { timeout: 60_000 });
  await question.getByRole("button", { name: "Yes, go on" }).click();
  await expect(question.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(experiments.getByRole("status")).toHaveText("This pause is over.");
  await expect(goOn(page)).toHaveCount(0);
});
