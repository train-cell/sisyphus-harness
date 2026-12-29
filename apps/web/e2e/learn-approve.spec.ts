/**
 * "To approve" (plan §7.4, §10.3, H13 "Review flow", rows R3 and R16): what waits for the person, with everything that a yes is about before
 * the button, and nothing called accepted before the kernel has said so. Everything goes through the real command, kernel and store.
 */
import type { Browser, Locator, Page } from "@playwright/test";
import { policyId, ruleId } from "../../../packages/cli/src/parts/rules.ts";
import { Changes, CORE, ruleOf, settingOf } from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let changes: Changes;
const LESSON = "Απάντα πάντα στα ελληνικά.";
/** A model writes this. It must come out as these very letters. */
const MARKUP = `<img src=x onerror="document.title='έτρεξε'"> **έντονα** [σύνδεσμος](https://example.invalid)`;
/** Each test has a part of its own, because a part has one open change at most. */
const setting = (name: string) => policyId(`model-${name}`);
const rule = (name: string) => ruleId(`model-${name}`);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  changes = await Changes.in(shop);
  await changes.waits("ch-setting", setting("a"), settingOf(0.6, 3_000), {
    checks: [
      {
        ...{ check: "rights", state: "passed", code: "PASS", text: "it asks for nothing" },
        ...{ value: null, needed: null },
      },
      {
        ...{ check: "regression", state: "passed", code: "PASS", value: 0.02, needed: -0.1 },
        text: "a loss of more than 3.1 points is excluded, and 10.0 points are allowed",
      },
      {
        ...{ check: "critic", state: "passed", code: "PASS", text: MARKUP },
        ...{ value: null, needed: null },
      },
    ],
  });
  await changes.waits(
    "ch-core",
    "core.made-up",
    { "packages/cli/src/made-up.ts": "export const ONE = 1;\n" },
    { place: CORE },
  );
  await changes.propose("lesson-greek", rule("a"), ruleOf(LESSON), "lesson-greek");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const address = (path = "/learn/approve") => new URL(path, web.url).href;
async function opens(page: Page): Promise<void> {
  await signIn(page, address(), await web.anotherCode());
  await settled(page);
}
async function another(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await prefers(context, { language: "en" });
  const page = await context.newPage();
  await opens(page);
  return page;
}
/** The entry of a change, by its short name. */
const entry = (page: Page, id: string): Locator =>
  page
    .getByRole("main")
    .locator("li")
    .filter({ has: page.getByRole("heading", { level: 3 }) })
    .filter({ has: page.locator("code", { hasText: new RegExp(`^${id}$`) }) });
const button = (at: Locator, name: string) =>
  at.getByRole("button", { name: new RegExp(`^${name}`) });
const dialog = (page: Page) => page.getByRole("dialog");
const TRY = "Yes, try it";
const USE = "Yes, use it";
const ACCEPTED = "The kernel has written down your yes.";

test("everything that a yes is about stands before the button", async ({ page, context }) => {
  await prefers(context, { language: "en" });
  await opens(page);
  const one = entry(page, "ch-setting");
  await expect(one).toContainText("Words and settings that the harness reads.");
  await expect(one).toContainText("It asks for no new right.");
  await expect(one).toContainText("Seen: of 100 tasks 2 more are solved.");
  await expect(one).toContainText("a loss of more than 3.1 points is excluded");
  await expect(one).toContainText("Tokens: 120,000. Money: Not measured. Minutes: 0.5.");
  await expect(one).toContainText("It has no end date.");
  await expect(one.getByRole("table", { name: /compaction\.json/ })).toContainText("0.6");
  // What the critic wrote is a quotation, letter by letter: no picture, no bold word and no link comes out of it.
  await expect(one.locator("blockquote")).toHaveText(MARKUP);
  await expect(page.locator("main img, main blockquote a")).toHaveCount(0);
  await expect(page).not.toHaveTitle(/έτρεξε/);
  await isAccessible(page);
});

test("the words of a lesson stand there letter by letter, and without them nobody can say yes", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, address("/learn"), await web.anotherCode());
  // stands in: a server that cannot read the lines of a change.
  await page.route(/\/evolve\/candidates\/lesson-greek\/change$/, (route) => route.abort());
  await page.goto(address());
  const lesson = entry(page, "lesson-greek");
  await expect(button(lesson, "No, refuse it")).toBeVisible();
  await expect(button(lesson, USE)).toHaveCount(0);
  await page.unrouteAll();
  await page.reload();
  await expect(lesson).toContainText("This counts with your yes, letter by letter");
  await expect(lesson.getByRole("table", { name: /RULE\.md/ })).toContainText(LESSON);
  await button(lesson, USE).click();
  await expect(dialog(page)).toContainText("It is in use from the next conversation on.");
  await expect(dialog(page)).toContainText("Your yes counts for exactly these lines.");
  await page.keyboard.press("Escape");
  expect((await changes.story("lesson-greek")).status).toBe("staged");
});

standsInEveryLook(
  "learn-approve",
  () => web,
  "/learn/approve",
  async (page, look) => {
    await button(entry(page, "ch-core"), "(?:Yes to this version|Ναι σε αυτή την έκδοση)").click();
    await look("2-question");
    await page.keyboard.press("Escape");
  },
);

test("a yes to a change of the program says that nothing is merged, and where the folder is", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await opens(page);
  const core = entry(page, "ch-core");
  await expect(core).toContainText("Your yes merges nothing.");
  await expect(core).toContainText("store/prs/ch-core/");
  await button(core, "Yes to this version").click();
  await expect(dialog(page)).toContainText("Nothing of it is in the program yet");
  await button(dialog(page), "Yes to this version").click();
  await expect(core.getByRole("status")).toContainText(ACCEPTED);
  await expect(core.getByRole("status")).toContainText("you merge it yourself");
  await expect(core.getByRole("status")).not.toContainText("in use");
  expect((await changes.story("ch-core")).status).toBe("approved");
});

test("nothing says accepted before the kernel has, a second press sends nothing, and another window hears how it stands", async ({
  page,
  context,
  browser,
}) => {
  await changes.waits("ch-double", setting("double"), settingOf(0.7, 3_000));
  await prefers(context, { language: "en" });
  await opens(page);
  const late = await another(browser);
  await button(entry(late, "ch-double"), TRY).click();

  let asked = 0;
  const { promise: goesOn, resolve: letGo } = Promise.withResolvers<void>();
  // stands in: a kernel that takes its time.
  await page.route(/\/candidates\/ch-double\/approve$/, async (route) => {
    asked += 1;
    await goesOn;
    await route.continue();
  });
  await button(entry(page, "ch-double"), TRY).click();
  await button(dialog(page), TRY).dblclick();
  await expect.poll(() => asked).toBe(1);
  await page.keyboard.press("Enter");
  await expect(page.getByText(ACCEPTED)).toHaveCount(0);
  expect((await changes.story("ch-double")).status).toBe("awaiting_approval");
  letGo();
  await expect(entry(page, "ch-double").getByRole("status")).toContainText(ACCEPTED);
  expect(asked).toBe(1);

  // The other window still shows the question. The same yes to the same version is written down already, and nothing is asked twice.
  const before = await changes.story("ch-double");
  await button(dialog(late), TRY).click();
  await expect(entry(late, "ch-double").getByRole("status")).toContainText(ACCEPTED);
  expect(await changes.story("ch-double")).toEqual(before);
  await late.context().close();
});

test("a lost answer is no success and no failure, and after a reload the page shows what the kernel says", async ({
  page,
  context,
}) => {
  await changes.waits("ch-lost", setting("lost"), settingOf(0.8, 3_000));
  await prefers(context, { language: "en" });
  await opens(page);
  // stands in: a line that breaks after the kernel has done it and before its answer has come.
  await page.route(/\/candidates\/ch-lost\/approve$/, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(entry(page, "ch-lost"), TRY).click();
  await button(dialog(page), TRY).click();
  await expect(dialog(page).getByRole("alert")).toContainText("nobody knows whether it was done");
  await expect(page.getByText(ACCEPTED)).toHaveCount(0);
  await picture(page, "learn-approve-lost", true);
  await page.reload();
  await settled(page);
  await expect(entry(page, "ch-lost")).toHaveCount(0);
  await page.goto(address("/learn"));
  await expect(entry(page, "ch-lost")).toContainText(/accepted, begins soon|is only watched/);
});

test("a yes to a change that has moved on does not count, and the page says why and how it stands", async ({
  page,
  context,
}) => {
  await changes.taught("lesson-before", rule("moved"), ruleOf("Ένα βήμα τη φορά."));
  await changes.propose(
    "lesson-after",
    rule("moved"),
    ruleOf("Ένα βήμα τη φορά.", "Γράφε σύντομα."),
    "lesson-after",
  );
  await prefers(context, { language: "en" });
  await opens(page);
  await button(entry(page, "lesson-after"), USE).click();
  // Meanwhile somebody takes back the version on which it stands.
  await changes.takeBack("lesson-before");
  await button(dialog(page), USE).click();
  // The kernel answers without an error and has given the change up. That is no success, and the page does not call it one.
  const said = entry(page, "lesson-after").getByRole("alert");
  await expect(said).toContainText("Your answer did not count");
  await expect(said).toContainText("The change stands now: ");
  await expect(said).toContainText("another version has become the live one meanwhile");
  await expect(page.getByText(ACCEPTED)).toHaveCount(0);
  expect((await changes.story("lesson-after")).status).toBe("undecided");
});

test("a no ends it with the reason of the person, and a yes from another window comes too late", async ({
  page,
  context,
  browser,
}) => {
  await changes.waits("ch-unwanted", setting("no"), settingOf(0.5, 3_000));
  await prefers(context, { language: "en" });
  await opens(page);
  const late = await another(browser);
  await button(entry(late, "ch-unwanted"), TRY).click();
  const one = entry(page, "ch-unwanted");
  await button(one, "No, refuse it").click();
  await dialog(page).getByLabel("Why (you may leave this empty)").fill("Δεν τη χρειάζομαι.");
  await button(dialog(page), "No, refuse it").click();
  await expect(one.getByRole("status")).toContainText("Refused.");
  const { status, reason } = await changes.story("ch-unwanted");
  expect([status, reason]).toEqual(["rejected", "Δεν τη χρειάζομαι."]);

  await button(dialog(late), TRY).click();
  await expect(dialog(late)).toContainText("Your answer did not count");
  await expect(dialog(late)).toContainText("Δεν τη χρειάζομαι.");
  await expect(late.getByText(ACCEPTED)).toHaveCount(0);
  await late.context().close();
});

test("a damaged record and a lesson that does not fit on the page take a no and never a yes", async ({
  page,
  context,
}) => {
  // More lines than the page gets of one file: the person could not have read all of them.
  const many = Array.from({ length: 2_100 }, (_, index) => `Κανόνας ${index}.`);
  await changes.propose("lesson-long", rule("long"), ruleOf(...many), "lesson-long");
  await changes.waits("ch-hurt", setting("hurt"), settingOf(0.4, 3_000));
  changes.damage(
    "ch-hurt",
    "UPDATE evolution_candidates SET summary_json = '{' WHERE candidate_id = ?",
  );
  await prefers(context, { language: "en" });
  await opens(page);
  const long = entry(page, "lesson-long");
  await expect(long).toContainText("Not all of its lines can be shown, so it takes no yes.");
  await expect(button(long, "No, refuse it")).toBeVisible();
  await expect(button(long, USE)).toHaveCount(0);
  const hurt = entry(page, "ch-hurt");
  await expect(hurt).toContainText("Its record is damaged, so it takes no yes.");
  await expect(button(hurt, TRY)).toHaveCount(0);
  await button(hurt, "No, refuse it").click();
  await button(dialog(page), "No, refuse it").click();
  await expect(hurt.getByRole("status")).toContainText("Refused.");
  expect((await changes.story("ch-hurt")).status).toBe("rejected");
});
