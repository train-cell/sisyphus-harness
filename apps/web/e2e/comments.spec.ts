/**
 * Comments on lines (plan §7.7 "Comments", §14 "comments"): on a change in one column and in two, on the plan of the agent, on a file and on the
 * source of a preview. Each becomes one precise instruction, and the test reads what the model has really got. The kernel, the command and the
 * files are real. stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { bash, Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { type replay, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

type Model = Awaited<ReturnType<typeof replay>>["server"];

let stage: Stage;
let web: Web;
let done = "";
const PLAN = "1. Read a.txt\n2. Replace the line\n3. Build the page\n";
const PAGE_TEXT = "<!doctype html>\n<h1>Γεια</h1>\n<p>One line.</p>\n";
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open();
  stage = Stage.in(shop);
  await shop.scene([
    bash("printf 'δύο\\nτρία\\n' > a.txt", "c1"),
    bash(`printf '%s' '${PAGE_TEXT}' > page.html`, "c2"),
    says(text(PLAN)),
  ]);
  done = await stage.begins("Σχεδίασε την αλλαγή", "--mode", "accept-edits", "--check", "true");
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id: done })).state)
    .toBe("succeeded");
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** What the person has said to the model, message by message. */
const heard = (model: Model): string =>
  model.player.requests.map(({ request }) => JSON.stringify(request)).join("\n");

async function comments(where: Locator, line: string | RegExp, words: string): Promise<void> {
  await where.getByRole("button", { name: line, exact: true }).click();
  const field = where.getByRole("textbox", { name: "What should happen here?" });
  await expect(field).toBeFocused();
  await field.fill(words);
  await field.press("ControlOrMeta+Enter");
  await expect(field).toHaveCount(0);
  await expect(where.getByText(words)).toBeVisible();
}

const waiting = (page: Page, name: string) => page.getByRole("region", { name });
const fileOf = (page: Page, name: string) =>
  page.locator("details").filter({ has: page.locator("summary", { hasText: name }) });

test("on changes and on the plan go to the model as one instruction, and begin the next run of the session", async ({
  page,
}) => {
  await signIn(page, `${origin()}/runs/${done}`, await web.anotherCode());

  // Nobody has to write one, and an empty one is not kept.
  const file = fileOf(page, "a.txt");
  await file.getByRole("button", { name: "Comment on line 2", exact: true }).click();
  await file.getByRole("button", { name: "Keep this comment" }).click();
  await expect(file.getByText("Write what should happen here.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(file.getByRole("button", { name: "Comment on line 2", exact: true })).toBeFocused();

  await comments(file, "Comment on line 1 as it was before", "Φέρ' την πίσω.");
  // The same number means another line in each version.
  await comments(file, "Comment on line 1", "Γράψ' το με κεφαλαίο.");
  await page.getByRole("button", { name: "Comment on its lines" }).click();
  const plan = page.getByRole("region", { name: "Text of Answer of the agent" });
  await comments(plan, "Comment on line 2", "Κράτησε και την παλιά γραμμή.");
  await isAccessible(page);
  await picture(page, "comments-wide-dark-en");

  const list = waiting(page, "3 comments that are not sent yet");
  await comments(plan, "Comment on line 3", "This one goes away again.");
  await waiting(page, "4 comments that are not sent yet")
    .getByRole("button", { name: /^Remove: the answer .*, line 3$/ })
    .click();
  await expect(list).toBeVisible();

  const model = await stage.shop.modelSays([says(text("Το διόρθωσα."))]);
  await list.getByRole("button", { name: "Send 3 to the agent" }).click();
  await page.getByRole("link", { name: "Follow it" }).click();
  await expect(page.getByText("Το διόρθωσα.")).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`${done}$`));
  const instruction = [
    "Comments on lines. Do what each of them says at its place:",
    "",
    "1. a.txt, line 1 of the version before the changes: `ένα`",
    "   Φέρ' την πίσω.",
    "2. a.txt, line 1: `δύο`",
    "   Γράψ' το με κεφαλαίο.",
    "3. the answer “1. Read a.txt 2. Replace the line 3. Build the page”, line 2: `2. Replace the line`",
    "   Κράτησε και την παλιά γραμμή.",
  ].join("\n");
  expect(heard(model)).toContain(JSON.stringify(instruction).slice(1, -1));
  // The same session goes on, so the model knows the plan that the comments are about.
  expect(heard(model)).toContain(JSON.stringify(PLAN.trim()).slice(1, -1));
});

test("reach a run that is still at work, after the step that it does", async ({ page }) => {
  const model = await stage.shop.modelSays([
    bash("printf 'τέσσερα\\n' >> a.txt", "c1"),
    bash("date", "c2"),
    says(text("Εντάξει.")),
  ]);
  const run = await stage.begins("Γράψε κι άλλη γραμμή", "--mode", "accept-edits");
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  await expect(page.getByRole("button", { name: /^Allow/ }).first()).toBeVisible();
  const file = fileOf(page, "a.txt");
  await comments(file, "Comment on line 3", "Not four but five.");
  const list = waiting(page, "1 comment that is not sent yet");
  await expect(list.getByText("The run gets them after the step that it does now.")).toBeVisible();
  await list.getByRole("button", { name: "Send it to the agent" }).click();
  await expect(page.getByText(/^Sent\. The run reads them/)).toBeVisible();
  expect(heard(model)).not.toContain("Not four but five.");
  await page
    .getByRole("button", { name: /^Allow/ })
    .first()
    .click();
  await expect(page.getByText("Εντάξει.")).toBeVisible();
  expect(heard(model)).toContain("Not four but five.");
});

test("words that a run had no time to read are shown, and a new run can begin with them", async ({
  page,
}) => {
  await stage.shop.modelSays([bash("date", "c1"), says(text("Ποτέ."))]);
  const run = await stage.begins("Τι ώρα είναι;", "--mode", "accept-edits");
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  await expect(page.getByRole("button", { name: /^Allow/ }).first()).toBeVisible();
  await page.getByRole("textbox", { name: "Tell the run something" }).fill("Και τι μέρα;");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/^Sent\. The run reads it/)).toBeVisible();
  const late = page.getByRole("region", { name: "The run had ended before it read this" });
  await expect(late).toHaveCount(0);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop the run" }).click();
  await expect(late.getByText("Και τι μέρα;")).toBeVisible();
  await expect(page.getByText(/^Sent\. The run reads it/)).toHaveCount(0);
  await isAccessible(page);
  await picture(page, "unread-wide-dark-en");

  const model = await stage.shop.modelSays([says(text("Παρασκευή."))]);
  await late.getByRole("button", { name: "Begin a new run with it" }).click();
  await expect(page.getByText("Παρασκευή.")).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`${run}$`));
  expect(heard(model)).toContain("Και τι μέρα;");
  await page.goto(`${origin()}/runs/${run}`);
  await expect(page.getByRole("heading", { name: "Τι ώρα είναι;" }).first()).toBeVisible();
  await expect(late).toHaveCount(0);
});

test("on two columns name the side on which the line stands", async ({ page, context }) => {
  await prefers(context, { language: "el", theme: "light" });
  await signIn(page, `${origin()}/runs/${done}`, await web.anotherCode());
  await page.getByRole("button", { name: "Παλιό και νέο δίπλα δίπλα" }).click();
  const file = fileOf(page, "a.txt");
  await expect(file.getByRole("columnheader", { name: "Πριν" })).toBeAttached();
  const before = "Σχόλιο στη γραμμή 1, όπως ήταν πριν";
  const row = file.locator("tr").filter({ has: page.getByRole("button", { name: before }) });
  // What was taken out and what came in its place stand in one row.
  await expect(row).toContainText("ένα");
  await expect(row).toContainText("δύο");
  await row.getByRole("button", { name: before }).click();
  await file.getByRole("textbox", { name: "Τι θέλεις να γίνει εδώ;" }).fill("Αυτή ήταν σωστή.");
  await file.getByRole("button", { name: "Κράτησε το σχόλιο" }).click();
  await expect(waiting(page, "1 σχόλιο που δεν στάλθηκε ακόμα")).toContainText(
    "a.txt, γραμμή 1 της έκδοσης πριν από τις αλλαγές",
  );
  await isAccessible(page);
  await picture(page, "comments-columns-light-el");
});

test("on files make a new task, also from the source of a page that was drawn", async ({
  page,
}) => {
  writeFileSync(stage.shop.inProject("lines.txt"), "one\ntwo\nthree\nfour\n");
  await signIn(page, `${origin()}/work/files#file=lines.txt`, await web.anotherCode());
  const text = page.getByRole("region", { name: "Text of lines.txt" });
  // The whole table is one stop for the Tab key, and the arrows go from line to line.
  await text.getByRole("button", { name: "Comment on line 1", exact: true }).focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await expect(text.getByRole("button", { name: "Comment on line 3", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Three should be 3.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(text.getByRole("button", { name: "Comment on line 3", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(text.getByRole("button", { name: /^Remove/ })).toBeFocused();

  await page.getByRole("link", { name: "page.html" }).click();
  await expect(page.locator("iframe")).toBeVisible();
  await page.getByRole("button", { name: "Show as text" }).click();
  await comments(
    page.getByRole("region", { name: "Text of page.html" }),
    "Comment on line 2",
    "A shorter title.",
  );
  await page.getByRole("button", { name: "Make a new task of them" }).click();
  await expect(page).toHaveURL(`${origin()}/`);
  const goal = page.getByRole("textbox", { name: "Task" });
  await expect(goal).toHaveValue(
    [
      "Comments on lines. Do what each of them says at its place:",
      "",
      "1. lines.txt, line 3: `three`",
      "   Three should be 3.",
      "2. page.html, line 2: `<h1>Γεια</h1>`",
      "   A shorter title.",
    ].join("\n"),
  );
});
