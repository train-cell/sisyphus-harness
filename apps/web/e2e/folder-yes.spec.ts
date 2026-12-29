/**
 * The first task of a new project ends with its tests, for somebody who works only on the page (finding H-3 of the audit, plan §6.1): the page shows what
 * the folder starts, the person says yes there, and the check runs. The run, its worker, the kernel and the sandbox are the real ones.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const DONE = says(text("Έτοιμο."));
/** For the end of a run with its check, on a computer that does other things as well. */
const ENDS = { timeout: 60_000 };
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  test.setTimeout(240_000);
  stage = await Stage.open();
  await stage.shop.scene([DONE]);
  const scripts = { test: "test -f b.txt" };
  writeFileSync(stage.shop.inProject("package.json"), JSON.stringify({ name: "p", scripts }));
  stage.shop.git("add", ".");
  stage.shop.git("commit", "--quiet", "-m", "tests");
  await opensNpm();
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** Not every computer that runs this test has npm. stands in: npm, for its one word `test`: the script of the package, in a shell. */
const NPM = `#!/bin/sh
[ "$1" = test ] || exit 0
exec /bin/sh -c "$(/usr/bin/sed -n 's/.*"test":"\\([^"]*\\)".*/\\1/p' package.json)"
`;

/** As a person opens the folder of a program for the commands of a run. */
async function opensNpm(): Promise<void> {
  const bin = join(stage.shop.at.home, "..", "tools", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "npm"), NPM, { mode: 0o755 });
  // macOS looks at a new program at its first start, for half a minute when many others are new too. Here nobody waits for a check.
  execFileSync(join(bin, "npm"), ["nothing"]);
  const env = { ...stage.shop.env, PATH: bin };
  const opened = await stage.shop.cli(["sandbox", "open", "--yes"], { env });
  expect(opened.exit, opened.screen).toBe(0);
}

const origin = () => new URL(web.url).origin;
const answers = () => join(stage.shop.at.home, "config", "folders.json");
const begins = async (page: Page, words: string) => {
  await page.getByRole("textbox", { name: "Εργασία" }).fill(words);
  await page.getByRole("radio", { name: /^Επεξεργασία/ }).check();
};

test("without a yes the check says why it did not run and offers the yes, and with one the next task passes", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await prefers(context, { language: "el", theme: "light" });
  await signIn(page, origin(), await web.anotherCode());
  await stage.shop.modelSays([writes("b.txt", "δύο\n"), DONE]);
  await page.getByRole("button", { name: "Ξεκίνα" }).click();
  await begins(page, "Γράψε το b.txt");
  const asks = page.getByRole("region", {
    name: "Να ξεκινά αυτός ο φάκελος τα παρακάτω, όπως είναι τώρα;",
  });
  await expect(asks).toContainText("test: test -f b.txt");
  await fitsIn(page);
  await isAccessible(page);
  await asks.getByRole("button", { name: "Να μένουν κλειστά" }).scrollIntoViewIfNeeded();
  await picture(page, "folder-ask-el");
  // The person begins without an answer.
  await page.getByRole("button", { name: "Ξεκίνα" }).click();
  await expect(page).toHaveURL(/\/runs\/run-/);
  await expect(page.locator("main")).toContainText("ένας έλεγχος δεν έτρεξε", ENDS);
  await page.getByRole("tab", { name: "Έλεγχοι" }).click();
  await expect(page.getByRole("tabpanel")).toContainText(
    "Λείπει το ναι σου σε όσα ξεκινά αυτός ο φάκελος",
  );
  expect(existsSync(answers())).toBe(false);
  await asks.getByRole("button", { name: "Να τα ξεκινά" }).click();
  await expect(asks).toContainText("Έχεις πει ναι ακριβώς σε αυτά.");
  expect(readFileSync(answers(), "utf8")).toContain('"answer": "yes"');
  await isAccessible(page);

  await stage.shop.modelSays([writes("c.txt", "τρία\n"), DONE]);
  await page.goto(`${origin()}/`);
  await page.getByRole("button", { name: "Ξεκίνα" }).click();
  await begins(page, "Γράψε το c.txt");
  await expect(asks).toHaveCount(0);
  await page.getByRole("button", { name: "Ξεκίνα" }).click();
  await expect(page).toHaveURL(/\/runs\/run-/);
  await expect(page.locator("main")).toContainText("Έγινε, και οι έλεγχοι πέρασαν", ENDS);

  await page.goto(`${origin()}/settings/permissions`);
  await expect(asks).toContainText("Έχεις πει ναι ακριβώς σε αυτά.");
  await asks.getByRole("button", { name: "Να μένουν κλειστά" }).click();
  await expect(asks).toContainText("Έχεις πει όχι σε αυτά.");
  await isAccessible(page);
});
