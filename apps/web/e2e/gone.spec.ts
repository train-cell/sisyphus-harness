/**
 * A run whose program was killed (plan H12, H13): in the record it works for ever, and every page says what is true, with the way on. The run,
 * its program and the kill are real; only the model is played.
 */
import { BRAND } from "@harness/protocol";
import { openAccount } from "../../../packages/cli/test/support/account.ts";
import { killedAtWork, killedInCommand } from "../../../packages/cli/test/support/cut-off.ts";
import { given } from "../../../packages/cli/test/support/given.ts";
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

test("a run whose program was killed before its first step is not told as accepted for ever, and it can be gone on with", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const goal = "Think about the first step";
  const id = "run-never-begun";
  const { origin } = new URL(web.url);
  await signIn(page, `${origin}/runs/${id}`, await web.anotherCode());
  // The kernel has it, and gives its program five seconds.
  await given(stage.shop, id, goal);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(goal);
  const main = page.getByRole("main");
  // Nobody touches the page.
  await expect(page.locator("[data-stays], main").getByText(GONE).first()).toBeVisible(LONG);
  await expect(main.getByText("Accepted")).toHaveCount(0);
  await page.getByRole("tab", { name: "Checks" }).click();
  const next = page.getByRole("region", { name: "What you can do now" });
  await expect(next).toContainText(`resume ${id}`);
  await isAccessible(page);
  await picture(page, "gone-never-begun", true);
  await page.goto(`${origin}/`);
  const works = page.getByRole("region", { name: "What works or waits" });
  await expect(works.getByRole("listitem").filter({ hasText: goal })).toContainText(GONE);

  await stage.shop.modelSays([says(text("The first step is done."))]);
  const on = await stage.shop.cli(["resume", id]);
  expect(on.exit, on.screen).toBe(0);
  await page.goto(`${origin}/runs/${id}`);
  await expect(page.getByText("The first step is done.").first()).toBeVisible();
  await expect(page.getByText(GONE)).toHaveCount(0);
});

test("words for a run whose program is gone wait for whoever goes on with it, and the page says so beside the field", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const goal = "Think about words that wait";
  const { origin } = new URL(web.url);
  const id = await killedAtWork(stage.shop, goal, async (runId) => {
    await signIn(page, `${origin}/runs/${runId}`, await web.anotherCode());
    // While somebody works on it, the field says when the words are read.
    await expect(page.getByText("It reads this after the step that it does now.")).toBeVisible();
  });
  const waits = page.getByText("Nobody works on this run now. It reads this when it goes on");
  await expect(waits).toBeVisible(LONG);
  await expect(page.getByText("after the step that it does now")).toHaveCount(0);
  await expect(page.getByText(`${BRAND.command} resume ${id}`, { exact: true })).toBeVisible();
  await page.getByLabel("Tell the run something").fill("Think of the number seven.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Kept. The run reads it when it goes on.")).toBeVisible();
  await isAccessible(page);
  await picture(page, "gone-words", true);

  // A comment on a line of its files waits in the same way.
  await page.goto(`${origin}/work/files/${id}#file=a.txt`);
  const file = page.getByRole("region", { name: "Text of a.txt" });
  await file.getByRole("button", { name: "Comment on line 1", exact: true }).click();
  await page.keyboard.type("This line stays.");
  await page.keyboard.press("ControlOrMeta+Enter");
  const list = page.getByRole("region", { name: "1 comment that is not sent yet" });
  await expect(
    list.getByText("Nobody works on this run now. It gets them when it goes on."),
  ).toBeVisible();
  await list.getByRole("button", { name: "Send it to the agent" }).click();
  await expect(page.getByText("Kept. The run reads them when it goes on.")).toBeVisible();
  await page.goto(`${origin}/runs/${id}`);
  await expect(waits).toBeVisible();

  const server = await stage.shop.modelSays([says(text("Seven it is."))]);
  const on = await stage.shop.cli(["resume", id]);
  expect(on.exit, on.screen).toBe(0);
  const heard = server.player.requests
    .at(-1)
    ?.request.messages.map((one) => one.text)
    .join("\n");
  expect(heard).toContain("Think of the number seven.");
  expect(heard).toContain("This line stays.");
  await expect(page.getByText("Seven it is.").first()).toBeVisible();
  await expect(waits).toHaveCount(0);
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
  // The list begins with what the person has asked for, and this is the harness's own.
  await signIn(page, `${origin}/history#whose=all`, await web.anotherCode());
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
