/**
 * A run whose program was killed (plan H12, H13): in the record it works for ever, and every page says what is true, with the way on. The run,
 * its program and the kill are real; only the model is played.
 */
import { openAccount } from "../../../packages/cli/test/support/account.ts";
import { killedAtWork, killedInCommand } from "../../../packages/cli/test/support/cut-off.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const GOAL = "Think about it for a very long time";
const GONE = "Its program has ended without a word";
/** The page looks every ten seconds, and the kernel gives a program five to come back. */
const LONG = { timeout: 40_000 };

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Nobody has asked."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

test("a page that is open sees it, the lists say the same, and the line for the terminal is a way on", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const { origin } = new URL(web.url);
  const now = page.locator("[data-stays], main").getByText(GONE);
  const id = await killedAtWork(stage.shop, GOAL, async (runId) => {
    await signIn(page, `${origin}/runs/${runId}`, await web.anotherCode());
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GOAL);
    await expect(page.getByRole("main").getByText("Waits for the model").first()).toBeVisible();
    await expect(now).toHaveCount(0);
  });
  // Nobody has touched the page.
  await expect(now.first()).toBeVisible(LONG);
  await expect(page.getByRole("main").getByText("Waits for the model")).toHaveCount(0);
  await page.getByRole("tab", { name: "Checks" }).click();
  const next = page.getByRole("region", { name: "What you can do now" });
  await expect(next).toContainText("What it has done is still there.");
  await expect(next).toContainText(`resume ${id}`);
  await picture(page, "gone-run", true);
  await isAccessible(page);

  await page.goto(`${origin}/`);
  const works = page.getByRole("region", { name: "What works or waits" });
  await expect(works.getByRole("listitem").filter({ hasText: GOAL })).toContainText(GONE);
  await page.goto(`${origin}/history`);
  const line = page.getByRole("main").getByRole("link", { name: new RegExp(GOAL) });
  await expect(line).toContainText(GONE);

  await page.setViewportSize({ width: 320, height: 800 });
  await fitsIn(page);

  // What the page says is what the terminal does.
  await stage.shop.modelSays([says(text("I have thought about it."))]);
  const on = await stage.shop.cli(["resume", id]);
  expect(on.exit, on.screen).toBe(0);
  await page.reload();
  await expect(line).not.toContainText(GONE);
});

test("of a run with an action whose end nobody knows the pages say that, although nobody works on it either", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const goal = "Run something long";
  const id = await killedInCommand(stage.shop, goal);
  const { origin } = new URL(web.url);
  const unknown = "Not known what became of a change";
  await signIn(page, `${origin}/runs/${id}`, await web.anotherCode());
  await expect(page.getByRole("main").getByText(unknown).first()).toBeVisible();
  await page.getByRole("tab", { name: "Checks" }).click();
  const next = page.getByRole("region", { name: "What you can do now" });
  await expect(next).toContainText(`resume ${id}`);
  await expect(page.getByText(GONE)).toHaveCount(0);
  await page.goto(`${origin}/history`);
  const line = page.getByRole("main").getByRole("link", { name: new RegExp(goal) });
  await expect(line).toContainText(unknown);
});

test("the account of a trial of the harness is no work that lost its program: the first page is silent about it, and the lists say how it stands", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const goal = "Try one change";
  await openAccount(stage.shop.at.system, "evolve-one-0", goal);
  const { origin } = new URL(web.url);
  await signIn(page, `${origin}/history`, await web.anotherCode());
  const line = page.getByRole("main").getByRole("link", { name: new RegExp(goal) });
  await expect(line).toContainText("Accepted");
  await expect(line).not.toContainText(GONE);
  await page.goto(`${origin}/`);
  const works = page.getByRole("region", { name: "What works or waits" });
  // The list is there, and this run is not in it.
  await expect(works.getByRole("listitem").or(works.getByText("Nothing")).first()).toBeVisible();
  await expect(works).not.toContainText(goal);
});

test("the page says it in Greek", async ({ page, context }) => {
  await prefers(context, { language: "el" });
  const id = await killedAtWork(stage.shop, "Σκέψου το πολύ");
  const { origin } = new URL(web.url);
  await signIn(page, `${origin}/runs/${id}`, await web.anotherCode());
  await expect(
    page.getByRole("main").getByText("Το πρόγραμμά της έκλεισε απότομα").first(),
  ).toBeVisible();
});
