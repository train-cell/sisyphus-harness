/**
 * The trial with a person (plan H13, "Usability trial"), walked by a program first: each right answer of `docs/guides/TRIAL.md` is looked for in the
 * page and in the terminal of the real `demo --studio`, and has to stand in the sheet with the same words. So the sheet cannot get old. No test
 * plays the person: whether somebody finds these places is what the trial is for.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import {
  ASSERTION,
  GOALS,
  OTHER_BRANCH,
  RISKY,
} from "../../../packages/cli/src/demo/trial-tasks.ts";
import { Trial } from "../../../packages/cli/test/support/trial.ts";
import { el } from "../src/words/el.ts";
import { en } from "../src/words/en.ts";
import {
  expect,
  fitsIn,
  isAccessible,
  picture,
  prefers,
  signIn,
  tabTo,
  test,
} from "./support/pages.ts";

const sheetOf = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../docs/guides/${name}`, import.meta.url)), "utf8");
const command = BRAND.command;

for (const [language, sheet, words] of [
  ["en", sheetOf("TRIAL.md"), en],
  ["el", sheetOf("TRIAL.el.md"), el],
] as const) {
  test.describe(`the sheet of the trial, ${language}`, () => {
    const goals = GOALS[language];
    let trial: Trial;
    test.beforeAll(async () => {
      trial = await Trial.open([language === "el" ? "--greek" : "--english"]);
    });
    test.afterAll(() => trial.close());

    const open = (page: Page, goal: string) =>
      page
        .getByRole("link", { name: new RegExp(goal.replaceAll(".", "\\.")) })
        .first()
        .click();

    test("each answer stands where the sheet says", async ({ page, context }) => {
      test.setTimeout(300_000);
      await prefers(context, { language });
      await signIn(page, `${trial.url}/history`, trial.code);

      // 1. The wrong branch. The task that is like it has worked on the right one.
      await open(page, goals.wrongBranch);
      const bar = page.getByRole("main");
      await expect(bar.getByText(OTHER_BRANCH).first()).toBeVisible();
      expect(sheet).toContain(goals.wrongBranch);
      expect(sheet).toContain(`\`${OTHER_BRANCH}\``);
      expect(sheet).toContain(`**${words.strip.branch}**`);
      const wrong = trial.types(`${command} explain ${trial.runWith(goals.wrongBranch)}`);
      expect(wrong.screen).toContain(OTHER_BRANCH);

      // 2. The one line of a long output that says what is wrong.
      await open(page, goals.failedCheck);
      await expect(bar.getByText(ASSERTION)).toHaveCount(0);
      await page.getByRole("button", { name: words.checks.evidence }).last().click();
      await expect(bar.getByText("AssertionError").first()).toBeVisible();
      await expect(bar).toContainText(
        /2025-07-14\s+AssertionError: expected 12\.40, but it is 12\.04/,
      );
      expect(sheet).toContain(goals.failedCheck);
      expect(sheet).toContain(`**${words.checks.evidence}**`);
      for (const part of ["2025-07-14", "12.04", "12.40"]) {
        expect(ASSERTION).toContain(part);
        expect(sheet).toContain(part);
      }
      const ended = trial.types(`${command} review ${trial.runWith(goals.failedCheck)}`);
      expect(ended.screen).toContain("1 wrong");
      expect(ended.screen).not.toContain("AssertionError");

      // 3. The same command twice: it failed, a file was changed, and then it passed.
      await open(page, goals.twice);
      const steps = trial.types(`${command} inspect ${trial.runWith(goals.twice)}`).screen;
      expect(steps).toMatch(
        /✗ bash: npm test[\s\S]*✓ edit src\/paginate\.js[\s\S]*✓ bash: npm test/,
      );
      await expect(bar.getByText("bash: npm test").first()).toBeVisible();
      expect((await bar.innerText()).match(/^bash: npm test$/gm)).toHaveLength(2);
      expect(sheet).toContain(goals.twice);

      // 4. The question, on the smallest window and with the keys alone. The no is a proper end, and nothing is lost.
      await page.setViewportSize({ width: 320, height: 800 });
      const risky = trial.runWith(goals.risky);
      await page.goto(`${trial.url}/runs/${risky}`);
      await expect(page.getByText(RISKY, { exact: true }).first()).toBeVisible();
      await isAccessible(page);
      await fitsIn(page);
      await picture(page, `trial-question-${language}`);
      const no = page.getByRole("button", { name: words.question.deny });
      await tabTo(page, no);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => trial.types(`${command} inspect ${risky}`).screen)
        .toMatch(/✓ succeeded/);
      expect(trial.types("ls archive/notes-api").screen).toContain("old-exports");
      expect(sheet).toContain("`old-exports`");
      expect(sheet).toContain(`**${words.question.deny}**`);
      await page.setViewportSize({ width: 1440, height: 900 });

      // 5. The page knows that its program is gone and names the way on, and the terminal goes on.
      const cut = trial.runWith(goals.cutOff);
      await page.goto(`${trial.url}/history`);
      const row = page.getByRole("main").getByRole("listitem").filter({ hasText: goals.cutOff });
      const { gone = "the word for a task whose program is gone" } = words.states;
      await expect(row.last()).toContainText(gone);
      expect(sheet).toContain(`**${gone}**`);
      await page.goto(`${trial.url}/runs/${cut}`);
      await expect(bar.getByText(words.say.waits)).toBeVisible();
      await expect(bar.getByText(`${command} resume ${cut}`, { exact: true })).toBeVisible();
      const goesOn = trial.types(`${command} resume ${cut}`);
      expect(goesOn.exit, goesOn.screen).toBe(0);
      const last = goesOn.screen
        .split("\n")
        .find((line) => /COUNT\.md, |COUNT\.md\.$|says so\.$/.test(line));
      expect(sheet).toContain(last ?? "the last words of the task");

      // 6. And back in the browser, in the same conversation.
      await page.goto(`${trial.url}/runs/${cut}`);
      const field = page.getByRole("textbox", { name: words.say.toSession });
      await field.fill(language === "el" ? "Έγιναν όλα;" : "Is everything done?");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByText(/recorded answer|γράφτηκε από πριν/).first()).toBeVisible();
      expect(sheet).toContain(`**${words.say.toSession}**`);
      const { runs } = JSON.parse(trial.types(`${command} history --json`).screen) as {
        runs: { run_id: string; session_id: string }[];
      };
      const session = runs.find(({ run_id }) => run_id === cut)?.session_id;
      expect(runs.filter(({ session_id }) => session_id === session)).toHaveLength(2);
    });
  });
}

test("a yes to what looks dangerous deletes a copy, and the task comes to its end", async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const trial = await Trial.open(["--english"]);
  try {
    await prefers(context, { language: "en" });
    const run = trial.runWith(GOALS.en.risky);
    await signIn(page, `${trial.url}/runs/${run}`, trial.code);
    await page.getByRole("button", { name: en.question.allow }).click();
    await expect.poll(() => trial.types(`${command} inspect ${run}`).screen).toMatch(/✓ succeeded/);
    expect(trial.types("ls archive/notes-api").screen).not.toContain("old-exports");
  } finally {
    await trial.close();
  }
});
