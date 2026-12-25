/**
 * What a person types stays theirs (plan §7.7 "Comments", H13): it is not lost while something else happens, it stays with the line that they
 * have seen, and it says what they have seen. Where a secret is hidden from them, the page says so. The kernel, the command, the files and
 * the page are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { bash, Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let run = "";
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([
    bash("printf 'δύο\\nτρία\\n' > a.txt", "c1"),
    bash("date", "c2"),
    says(text("Έτοιμο.")),
  ]);
  // It waits for an answer to its second step, so it is at work for as long as these tests need.
  run = await stage.begins("Άλλαξε το a.txt", "--mode", "accept-edits");
  await shop.questionCode();
  web = await stage.web();
});
test.afterAll(() => stage.close());

const write = (name: string, content: string) => writeFileSync(stage.shop.inProject(name), content);
const goal = (page: Page) => page.getByRole("textbox", { name: "Task" });
const field = (page: Page) => page.getByRole("textbox", { name: "What should happen here?" });
const list = (page: Page, n: number) =>
  page.getByRole("region", {
    name: n === 1 ? "1 comment that is not sent yet" : `${n} comments that are not sent yet`,
  });
/** The number of a line in the changes of the run, among which stand the files of the other tests too. */
const lineOf = (page: Page, line: number) =>
  page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "a.txt" }) })
    .getByRole("button", { name: `Comment on line ${line}`, exact: true });
/** What the browser says when the person comes back to the window. The page reads its files again then. */
const comesBack = (page: Page) => page.evaluate(() => dispatchEvent(new Event("visibilitychange")));

/** Holds the next request to this address until the test lets it go. */
async function held(page: Page, address: string): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(address, async (route) => {
    await promise;
    await route.continue();
  });
  return resolve;
}

test("a comment has the number that the tools count, and names what nobody sees", async ({
  page,
}) => {
  // One old line end inside of the first line, one of another system, and signs without a shape in the others.
  write("ends.txt", "one\rstill one\r\ntwo\u2028still two\nthree\u200b!\n");
  await signIn(page, `${origin()}/work/files#file=ends.txt`, await web.anotherCode());
  await expect(page.getByText("3 lines", { exact: true })).toBeVisible();
  for (const line of [1, 2, 3]) {
    await page.getByRole("button", { name: `Comment on line ${line}`, exact: true }).click();
    await field(page).fill(`Words ${line}.`);
    await page.getByRole("button", { name: "Keep this comment" }).click();
  }
  // Where they wait, each one shows the line that it is about.
  await expect(list(page, 3)).toContainText("two⟨U+2028⟩still two");
  await page.getByRole("button", { name: "Make a new task of them" }).click();
  await expect(goal(page)).toHaveValue(
    [
      "Comments on lines. Do what each of them says at its place:",
      "",
      "1. ends.txt, line 1: `one⟨U+000D⟩still one`",
      "   Words 1.",
      "2. ends.txt, line 2: `two⟨U+2028⟩still two`",
      "   Words 2.",
      "3. ends.txt, line 3: `three⟨U+200B⟩!`",
      "   Words 3.",
    ].join("\n"),
  );
});

test("a comment stays with its line when the file changes under the hand", async ({ page }) => {
  write("moves.txt", "one\ntwo\nthree\n");
  await signIn(page, `${origin()}/work/files#file=moves.txt`, await web.anotherCode());
  await page.getByRole("button", { name: "Comment on line 3", exact: true }).click();
  await field(page).fill("Make it 3.");
  write("moves.txt", "zero\n");
  // What the page has read within the last second it does not read again.
  await page.waitForTimeout(1_100);
  const answer = page.waitForResponse(/files\/content/);
  await comesBack(page);
  // The page has read the new file, and the line that somebody writes about stays where it is.
  await answer;
  await expect(field(page)).toHaveValue("Make it 3.");
  await field(page).press("ControlOrMeta+Enter");
  await expect(list(page, 1)).toContainText("moves.txt, line 3");
  await expect(list(page, 1)).toContainText("three");
  await expect(page.getByText("1 line", { exact: true })).toBeVisible();
});

test("a new task takes the comments after the words that stand there already", async ({ page }) => {
  write("more.txt", "one\n");
  await signIn(page, origin(), await web.anotherCode());
  await goal(page).fill("Begin with the tests.");
  await page.getByRole("link", { name: "Files" }).click();
  await page.getByRole("link", { name: "more.txt" }).click();
  await page.getByRole("button", { name: "Comment on line 1", exact: true }).click();
  await field(page).fill("Make it 1.");
  await field(page).press("ControlOrMeta+Enter");
  await page.getByRole("button", { name: "Make a new task of them" }).click();
  await expect(goal(page)).toHaveValue(
    /^Begin with the tests\.\n\nComments on lines\..*\n\n1\. more\.txt, line 1: `one`\n {3}Make it 1\.$/,
  );
});

test("words that are typed while others are on their way stay", async ({ page }) => {
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  const say = page.getByRole("textbox", { name: "Tell the run something" });
  const goes = await held(page, "**/steer");
  await say.fill("First this.");
  await say.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Sending…" })).toBeVisible();
  await say.press("End");
  await say.pressSequentially(" Then that.");
  goes();
  await expect(page.getByText(/^Sent\. The run reads it/)).toBeVisible();
  await expect(say).toHaveValue("Then that.");
});

test("words that are not sent outlive the tab, the pane and the width of the window", async ({
  page,
}) => {
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  const say = page.getByRole("textbox", { name: "Tell the run something" });
  await say.fill("Not sent yet.");
  await lineOf(page, 1).click();
  await field(page).fill("Not kept yet.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(say).toHaveValue("Not sent yet.");
  await page.getByRole("tab", { name: /^Checks/ }).click();
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(say).toHaveValue("Not sent yet.");
  await page.getByRole("tab", { name: /^Changes/ }).click();
  await lineOf(page, 1).click();
  await expect(field(page)).toHaveValue("Not kept yet.");
  // Whoever leaves it has said that it can go.
  await page.getByRole("button", { name: "Leave it" }).click();
  await lineOf(page, 1).click();
  await expect(field(page)).toHaveValue("");
});

test("the focus stays near when a comment goes away", async ({ page }) => {
  write("focus.txt", "one\ntwo\n");
  await signIn(page, `${origin()}/work/files#file=focus.txt`, await web.anotherCode());
  for (const line of [1, 2]) {
    await page.getByRole("button", { name: `Comment on line ${line}`, exact: true }).click();
    await field(page).fill("Away with it.");
    await field(page).press("ControlOrMeta+Enter");
  }
  const lines = page.getByRole("region", { name: "Text of focus.txt" });
  await lines.getByRole("button", { name: "Remove: focus.txt, line 2" }).press("Enter");
  await expect(lines.getByRole("button", { name: "Comment on line 2", exact: true })).toBeFocused();
  await list(page, 1)
    .getByRole("button", { name: /^Remove/ })
    .press("Enter");
  await expect(list(page, 1)).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();

  await page.goto(`${origin()}/runs/${run}`);
  await lineOf(page, 2).click();
  await field(page).fill("Three with a big letter.");
  await field(page).press("ControlOrMeta+Enter");
  await page.getByRole("button", { name: "Send it to the agent" }).press("Enter");
  const sent = page.getByText(/^Sent\. The run reads them/);
  await expect(sent).toBeVisible();
  await expect(page.locator(":focus")).toContainText("Sent. The run reads them");
});

/** A run that is stopped before it could read these words. */
async function leaves(page: Page, goal: string, words: string): Promise<string> {
  await stage.shop.modelSays([bash("date", "c1"), says(text("Ποτέ."))]);
  const left = await stage.begins(goal, "--mode", "accept-edits");
  await page.goto(`${origin()}/runs/${left}`);
  await expect(page.getByRole("button", { name: /^Allow/ }).first()).toBeVisible();
  const say = page.getByRole("textbox", { name: "Tell the run something" });
  await say.fill(words);
  await say.press("ControlOrMeta+Enter");
  await expect(page.getByText(/^Sent\. The run reads it/)).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop the run" }).click();
  await expect(late(page)).toContainText(words);
  return left;
}
const late = (page: Page) =>
  page.getByRole("region", { name: "The run had ended before it read this" });
const begins = (page: Page) => page.getByRole("button", { name: "Begin a new run with it" });
/** The runs of the session in which this run was. */
async function runsBeside(left: string): Promise<number> {
  const { system } = stage.shop.at;
  const { session_id } = await system.call("run.get", { run_id: left });
  return (await system.call("run.list", { session_id })).runs.length;
}

test("words that a run did not read begin one new run, also out of several windows", async ({
  page,
  context,
}) => {
  await signIn(page, origin(), await web.anotherCode());
  const left = await leaves(page, "Τι ώρα είναι;", "Και τι μέρα;");
  // Two more windows show the same words. One presses at the same moment, and one when everything is over.
  const [second, third] = [await context.newPage(), await context.newPage()];
  for (const one of [second, third]) {
    await one.goto(`${origin()}/runs/${left}`);
    await expect(begins(one)).toBeVisible();
  }
  await stage.shop.modelSays([says(text("Παρασκευή.")), says(text("Σάββατο."))]);
  await Promise.all([begins(page).click(), begins(second).click()]);
  for (const one of [page, second]) {
    await expect(one).not.toHaveURL(new RegExp(`${left}$`));
    await expect(one.getByText("Παρασκευή.")).toBeVisible();
  }
  expect(new URL(page.url()).pathname).toBe(new URL(second.url()).pathname);
  await begins(third).click();
  await expect(late(third)).toHaveCount(0);
  expect(await runsBeside(left)).toBe(2);
});

test("words with a stored secret in them begin no run, and the page says why", async ({ page }) => {
  await signIn(page, origin(), await web.anotherCode());
  const left = await leaves(page, "Ποιος είναι;", "Ο κωδικός είναι korydallos_7741.");
  await stage.shop.at.owner.call("trust.secret_set", { name: "door", value: "korydallos_7741" });
  await page.reload();
  await expect(late(page)).toContainText("Ο κωδικός είναι ***.");
  await expect(late(page)).toContainText("A secret is hidden in this");
  await expect(begins(page)).toHaveCount(0);
  await late(page).getByRole("button", { name: "Leave it" }).click();
  await expect(late(page)).toHaveCount(0);
  expect(await runsBeside(left)).toBe(1);
});

test("a text in which a secret is hidden says so, wherever it is shown", async ({ page }) => {
  // The word is no secret yet, or the kernel would not run a command with it.
  const word = "amvrosia_9306";
  await stage.shop.modelSays([says(text("Έτοιμο."))]);
  const checked = await stage.begins("Ρώτα την πόρτα", "--check", `echo ${word}`);
  await expect
    .poll(async () => (await stage.shop.at.system.call("run.get", { run_id: checked })).state)
    .toBe("succeeded");
  write("door.html", `<p>The word is ${word}.</p>\n`);
  await stage.shop.at.owner.call("trust.secret_set", { name: "gate", value: word });
  await signIn(page, `${origin()}/runs/${checked}`, await web.anotherCode());

  await page.getByRole("tab", { name: /^Checks/ }).click();
  const checks = page.getByRole("tabpanel", { name: /^Checks/ });
  await checks.getByRole("button", { name: /^What it said/ }).click();
  await expect(checks.getByText("***")).toBeVisible();
  await expect(checks.getByText("Secrets were taken out of this text.")).toBeVisible();

  await page.getByRole("tab", { name: /^Changes/ }).click();
  const file = page.locator("details").filter({ hasText: "door.html" });
  await file.getByRole("button", { name: "Show as a page" }).click();
  await expect(page.frameLocator("iframe").getByText("The word is ***.")).toBeVisible();
  const changes = page.getByRole("tabpanel", { name: /^Changes/ });
  await expect(changes.getByText("Secrets were taken out of this text.")).toBeVisible();
});
