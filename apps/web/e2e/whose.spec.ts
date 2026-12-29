/**
 * What the page lists as the work of the person (plan §14, H13 "History"). A measurement of a model and the tries of the harness for itself
 * are runs too, and none of them is something that the person has asked for. The runs, the kernel and the page are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import type { Page } from "@playwright/test";
import { contractOf } from "../../../packages/runtime/test/support/contract.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const MINE = "Πες μου για τον φάρο";
const EXERCISE = "Ποια θύρα χρησιμοποιεί η υπηρεσία raven;";
const JOB = "Γράψε την πρωινή αναφορά";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  await shop.scene([says(text("Ανάβει στις οκτώ."))]);
  expect((await shop.cli(["run", MINE])).exit).toBe(0);
  // Both are newer than the run of the person.
  await other("eval_run", "exam", EXERCISE);
  await other("cron_run", "job", JOB);
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** A run that is not of the person, in a project of its own. It has ended. */
async function other(origin_id: "eval_run" | "cron_run", name: string, goal: string) {
  const { system } = stage.shop.at;
  const project_id = `project-${name}`;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "eval", mode: "ask", model_profile: "here/small", project_id },
  });
  const project = { project_id, root: "/tmp", display_name: name };
  const contract = { ...contractOf({ run_id: `run-${name}`, session_id, project }), goal };
  await system.call("run.submit", { contract, origin_id });
  await system.call("run.cancel", { run_id: `run-${name}` });
}

const goals = (page: Page) => page.getByRole("main").getByRole("link");
const whose = (page: Page) => page.getByRole("combobox", { name: "Whose work" });

test("the first page shows the last result of the person, and names its project", async ({
  page,
}) => {
  await signIn(page, web.url, await web.anotherCode());
  const proof = page.getByRole("region", { name: "The last result and what proves it" });
  await expect(proof.getByText(MINE)).toBeVisible();
  await expect(proof.getByText(/^έργο 1 · /)).toBeVisible();
  // The list at the side has no exercise either.
  const side = page.getByRole("region", { name: "Runs" });
  await expect(side.getByRole("link", { name: new RegExp(MINE) })).toBeVisible();
  await expect(page.getByText(EXERCISE)).toHaveCount(0);
});

test("the history lists it alone, and the rest after a word of the person", async ({ page }) => {
  await signIn(page, `${new URL(web.url).origin}/history`, await web.anotherCode());
  await expect(goals(page).filter({ hasText: MINE })).toBeVisible();
  await expect(goals(page).filter({ hasText: EXERCISE })).toHaveCount(0);
  await whose(page).selectOption({ label: "Also the jobs and the harness's own" });
  await page.getByRole("button", { name: "Show these runs" }).click();
  await expect(page).toHaveURL(/#whose=all$/);
  for (const goal of [MINE, EXERCISE, JOB])
    await expect(goals(page).filter({ hasText: goal })).toBeVisible();
  await page.reload();
  await expect(whose(page)).toHaveValue("all");
  await expect(goals(page).filter({ hasText: EXERCISE })).toBeVisible();
});

test("the windows beside each other and the palette offer it alone", async ({ page }) => {
  await signIn(page, `${new URL(web.url).origin}/work/split`, await web.anotherCode());
  await expect(page.getByRole("main").getByText(MINE).first()).toBeVisible();
  await expect(page.getByText(EXERCISE)).toHaveCount(0);
});
