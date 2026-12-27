/**
 * "Before and after" (plan §11.4 "Evolution lab", §10.3, rows R4 to R6): what the tests say about one change with it and without it, how
 * sure that is, what is missing, what the critic wrote, its lines, and its way step by step. The kernel has all of it.
 */
import type { Locator, Page } from "@playwright/test";
import { policyId, ruleId } from "../../../packages/cli/src/parts/rules.ts";
import { Changes, ruleOf, settingOf } from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";
import { trial } from "./support/trials.ts";

let stage: Stage;
let web: Web;
let changes: Changes;
/** A model writes this. It must come out as these very letters. */
const MARKUP = `<b>Καλή</b> αλλαγή. <script>document.title = "έτρεξε"</script> https://example.invalid`;
const none = { value: null, needed: null };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  changes = await Changes.in(shop);

  // Too few examples were tried, so the gate has not decided.
  await changes.propose("ch-few", policyId("model-few"), settingOf(0.6, 3_000));
  await trial(
    shop,
    "ch-few",
    {
      ...{ suite: "open-tasks", model: "local/tiny" },
      arms: {
        baseline: { solved: 30, of: 40, firstTry: 22, tokensEach: 1_200 },
        candidate: { solved: 33, of: 40, firstTry: 27, tokensEach: 950 },
      },
    },
    {
      ...{ suite: "replay-tasks", model: "replay-model" },
      arms: {
        baseline: { solved: 8, of: 10, firstTry: 8, tokensEach: 1_000 },
        candidate: { solved: 10, of: 10, firstTry: 9, tokensEach: 900 },
      },
    },
  );
  await changes.decide("ch-few", "defer", "owner", [
    { check: "rights", state: "passed", code: "PASS", text: "it asks for nothing", ...none },
    {
      ...{ check: "regression", state: "open", code: "DEFER_SAMPLE_TOO_SMALL" },
      ...{ text: "too few pairs", value: 40, needed: 125 },
    },
    { check: "critic", state: "passed", code: "PASS", text: MARKUP, ...none },
  ]);

  // Something else got worse, so the gate has said no. No run of it was written down.
  await changes.propose("ch-worse", policyId("model-worse"), settingOf(0.4, 3_000));
  await changes.decide("ch-worse", "reject", "owner", [
    {
      ...{ check: "regression", state: "failed", code: "REJECT_REGRESSION" },
      ...{ text: "a loss of more than 10.0 points cannot be excluded", value: -0.12, needed: -0.1 },
    },
  ]);
  await changes.tried("ch-good", policyId("replay-model"), settingOf(0.7, 3_000));
  await changes.taught("lesson-mine", ruleId("model-mine"), ruleOf("Απάντα στα ελληνικά."));
  web = await stage.web();
});
test.afterAll(() => stage.close());

const address = (id = "") => new URL(`/learn/change${id === "" ? "" : `/${id}`}`, web.url).href;
async function opens(page: Page, id = ""): Promise<Locator> {
  await signIn(page, address(id), await web.anotherCode());
  await settled(page);
  return page.getByRole("main");
}
const cells = (table: Locator, name: string): Locator =>
  table
    .getByRole("row")
    .filter({ has: table.page().getByRole("cell", { name, exact: true }) })
    .getByRole("cell");

test("what is not decided is a normal state, with what is missing in words that need no statistics", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-few");
  await expect(main).toContainText("not decided");
  await expect(main).toContainText("The tests give no answer yet.");
  await expect(main).toContainText("That is a normal answer.");
  await expect(main).toContainText("Not enough evidence yet: 40 of about 125 pairs");
  // Nothing is red: no check has failed.
  await expect(main.getByText("failed", { exact: true })).toHaveCount(0);
  await isAccessible(page);
});

test("both versions stand side by side with how sure that is, and a recording says that it is one", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-few");
  const open = main.getByRole("table", { name: /open-tasks$/ });
  await expect(cells(open, "Without the change")).toHaveText([
    ...["Without the change", "30", "40", "75%"],
    "60% and 86%",
  ]);
  await expect(cells(open, "With the change")).toHaveText([
    ...["With the change", "33", "40", "83%"],
    "68% and 91%",
  ]);
  const replay = main.getByRole("table", { name: /replay-tasks \(recording\)$/ });
  await expect(replay).toBeVisible();
  await expect(main).toContainText("A recording answered here in place of the model.");
  // The drawing says the same as the table, so whoever cannot see it loses nothing.
  await expect(main.locator("figure svg")).toHaveCount(4);
});

test("the five numbers that a person asks for stand there, and what nobody measured is not zero", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-few");
  const fact = (name: string) =>
    main.locator("dt", { hasText: name }).locator("xpath=following-sibling::dd[1]");
  await expect(fact("What worked before")).toHaveText("not decided");
  // Only the runs with a real model count here. A recording says nothing about the model.
  await expect(fact("Solved at the first try")).toHaveText("55% without it, 68% with it");
  await expect(fact("Tokens for each solved task")).toHaveText("1,200 without it, 950 with it");
  await expect(fact("Greek search")).toHaveText("Not measured");
  await expect(fact("Error in counting tokens")).toHaveText("Not measured");
});

test("each check says how it ended with its number, and the critic is quoted letter by letter", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-worse");
  await expect(main).toContainText("The tests say no.");
  const check = main.getByRole("listitem").filter({ hasText: "nothing else got worse" });
  await expect(check).toContainText("failed");
  await expect(check).toContainText("of 100 tasks 12 fewer are solved");
  await expect(check).toContainText("Still allowed: of 100 tasks 10 fewer are solved.");
  await expect(main).toContainText("No critic was asked about this change.");
  await expect(main).toContainText("No test run of this change is written down");

  await page.goto(address("ch-few"));
  await expect(main.locator("blockquote")).toHaveText(MARKUP);
  await expect(main.locator("blockquote a, blockquote b, blockquote script")).toHaveCount(0);
  await expect(page).not.toHaveTitle(/έτρεξε/);
});

test("its lines and its way stand there step by step, and what is over cannot be asked for again", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-good");
  await expect(main.getByRole("table", { name: /compaction\.json/ })).toContainText("0.7");
  await expect(main.locator("ol > li")).toContainText([
    /^Proposed/,
    /^You said yes/,
    /^is only watchedIt chose, and nothing was done with its choices\./,
    /^is on trialIn some of your conversations\./,
    /^in use/,
  ]);
  await expect(main.getByRole("button", { name: /^Take back/ })).toBeVisible();
  await page.goto(address("ch-worse"));
  await expect(main.locator("ol > li").last()).toContainText("not taken");
  await expect(main.getByRole("button", { name: /^Take back/ })).toHaveCount(0);
  await page.goto(address("lesson-mine"));
  await expect(main).toContainText("It comes from a correction of yours, so your yes is the test.");
});

test("an address of no change says so and leads on, and without one every change can be chosen", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const main = await opens(page, "ch-nobody");
  await expect(main).toContainText("There is no such change");
  await main.getByRole("link", { name: "Choose a change" }).click();
  await expect(page).toHaveURL(address());
  await expect(main.getByRole("heading", { level: 3 })).toHaveCount(4);
});

standsInEveryLook("learn-change", () => web, "/learn/change/ch-few");
