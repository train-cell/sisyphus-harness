/**
 * A yes to all commands like the one of a question (plan §6.2), given in the page: the rule stands there whole before it counts, the task goes on after
 * it, and the settings show it with the line that takes it back. The run, its worker, the kernel and the rules are the real ones.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bash } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const DONE = says(text("Έτοιμο."));
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([DONE]);
  writeFileSync(stage.shop.inProject("Makefile"), "docs:\n\t@echo docs >> ran.txt\n");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const rules = () => join(stage.shop.at.home, "config", "rules.toml");
const ran = () => stage.shop.inProject("ran.txt");
const EDITS = ["--mode", "accept-edits", "--check", "true", "--wait-minutes", "5"];

test("the person reads the rule, allows it for good, and is asked no more", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "dark" });
  await stage.shop.modelSays([bash("make docs", "c1"), bash("make docs", "c2"), DONE]);
  const run = await stage.begins("Χτίσε", ...EDITS);
  await stage.shop.questionCode();
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  const card = page.getByRole("article");
  await card.getByRole("button", { name: 'Πάντα για "make docs"…' }).click();
  await expect(card).toContainText("most_words = 2");
  await expect(card).toContainText("rules withdraw always-make-docs");
  await isAccessible(page);
  await picture(page, "always-rule-el");
  expect(existsSync(rules())).toBe(false);
  // Back: nothing has happened, and the question stands there as before.
  await card.getByRole("button", { name: "Πίσω, μόνο αυτή τη φορά" }).click();
  await expect(card).not.toContainText("most_words");
  await card.getByRole("button", { name: 'Πάντα για "make docs"…' }).click();
  await card.getByRole("button", { name: "Επίτρεψέ το από εδώ και πέρα" }).click();
  await expect(page.getByText("Επιτρέπεται από εδώ και πέρα.")).toBeVisible();
  await expect
    .poll(async () => (await stage.shop.at.system.call("run.get", { run_id: run })).state)
    .toBe("succeeded");
  // Both ran, and only the first one was asked about.
  expect(readFileSync(ran(), "utf8")).toBe("docs\ndocs\n");
  expect(readFileSync(rules(), "utf8")).toContain('id = "always-make-docs"');

  await page.goto(`${origin()}/settings/permissions`);
  await expect(page.getByRole("heading", { name: "Κανόνες και φάκελοι" })).toBeVisible();
  await expect(page.getByText("always-make-docs", { exact: true })).toBeVisible();
  await expect(page.getByText("Είπες ναι σε αυτό σε μια ερώτηση, στις")).toBeVisible();
  await expect(page.locator("code", { hasText: "rules withdraw always-make-docs" })).toBeVisible();
  await isAccessible(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await fitsIn(page);
  await picture(page, "permissions-el");
});

test("where a yes is for one time only, no such button stands there", async ({ page, context }) => {
  await prefers(context, { language: "en", theme: "light" });
  rmSync(rules(), { force: true });
  await stage.shop.modelSays([bash("make docs other", "c1"), DONE]);
  const run = await stage.begins("Build", ...EDITS);
  await stage.shop.questionCode();
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
  const card = page.getByRole("article");
  await expect(card.getByRole("button", { name: "Allow once" })).toBeVisible();
  await expect(card.getByRole("button", { name: /Always/ })).toHaveCount(0);
  await card.getByRole("button", { name: "Do not allow" }).click();
  await expect(page.getByText("Not allowed. The run is told so.")).toBeVisible();
});

test("the page shows what was said about a folder, and what has changed since", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en", theme: "light" });
  const file = stage.shop.inProject("package.json");
  writeFileSync(file, JSON.stringify({ name: "p", scripts: { test: "echo one" } }));
  const said = await stage.shop.cli(["folders", "refuse"]);
  expect(said.exit, said.screen).toBe(0);
  await signIn(page, `${origin()}/settings/permissions`, await web.anotherCode());
  const folders = page.getByRole("region", { name: "What your project folders may start" });
  await expect(folders).toContainText("No: tasks work without them");
  await expect(folders).toContainText("test: echo one");
  await expect(folders).not.toContainText("It is another one since");
  writeFileSync(file, JSON.stringify({ name: "p", scripts: { test: "echo two" } }));
  await page.reload();
  await expect(folders).toContainText("It is another one since. You are asked again");
  rmSync(file);
});
