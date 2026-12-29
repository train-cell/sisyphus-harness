/**
 * What somebody meets who has just begun, or who presses the wrong thing first (plan §14, H13): each area opens with its own page, a page
 * about one run or one change lets the person choose when the address names none, a task without a model says what to do and leads there,
 * and what is left out in a form is said beside its field, all in the language of the page and before anything goes to the server.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Read it."))]);
  await stage.shop.cli(["run", "--mode", "plan", "What does this do?"]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const title = (page: Page) => page.getByRole("heading", { level: 1 });

test("each area opens with the page that has its name, by a press and by its keys", async ({
  page,
}) => {
  await signIn(page, web.url, await web.anotherCode());
  const side = page.getByRole("navigation", { name: "Pages of the Studio" });
  for (const [number, name, path, first] of [
    [1, "Work", "/", null],
    [2, "Review", "/review", "Review"],
    [3, "History", "/history", "History"],
    [4, "Learn", "/learn", "What changed"],
    [5, "Settings", "/settings", "Settings"],
  ] as const) {
    await page.keyboard.press(`Alt+Digit${number}`);
    await expect(page).toHaveURL(`${origin()}${path}`);
    if (first !== null) await expect(title(page)).toHaveText(first);
    await expect(side.locator(`[aria-keyshortcuts="Alt+${number}"]`)).toHaveAttribute("href", path);
    await expect(side.locator(`[aria-keyshortcuts="Alt+${number}"]`)).toContainText(name);
  }
});

for (const [path, heading] of [
  ["/history/run", "Turns of a run"],
  ["/history/trace", "Waterfall"],
] as const)
  test(`${path} without a run lets the person choose one, and says nothing about a run that nobody named`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await signIn(page, `${origin()}${path}`, await web.anotherCode());
    await expect(title(page)).toHaveText(heading);
    await expect(page.getByText("Not measured")).toHaveCount(0);
    const choice = page.getByRole("list", { name: "Choose a run" });
    await fitsIn(page);
    await isAccessible(page);
    await choice.getByRole("link", { name: /What does this do\?/ }).click();
    await expect(page).toHaveURL(new RegExp(`${path}/run-[0-9a-f]{24}$`));
    await expect(title(page)).toHaveText(heading);
    await expect(choice).toHaveCount(0);
  });

test("the waterfall of a run that does not exist says that, and not that nothing was measured", async ({
  page,
}) => {
  await signIn(page, `${origin()}/history/trace/run-${"0".repeat(24)}`, await web.anotherCode());
  await expect(page.getByText(/^This is not here/)).toBeVisible();
  await expect(page.getByText("Not measured")).toHaveCount(0);
});

test("a task without a model says so in the language of the page, and leads to the search for one", async ({
  page,
  context,
}) => {
  const fresh = await Stage.open();
  try {
    rmSync(join(fresh.shop.at.home, "config", "models.json"), { force: true });
    const own = await fresh.web();
    await prefers(context, { language: "el" });
    await signIn(page, own.url, own.code);
    const task = page.getByRole("textbox", { name: "Εργασία" });
    await task.fill("Διόρθωσε το λάθος");
    await page.getByRole("button", { name: "Ξεκίνα", exact: true }).click();
    const told = page.getByRole("alert").filter({ hasText: "Δεν έχεις διαλέξει ακόμη μοντέλο" });
    await expect(told).toBeVisible();
    await expect(told).not.toContainText("no model");
    await expect(task).toHaveValue("Διόρθωσε το λάθος");
    await page.getByRole("link", { name: "Ψάξε για μοντέλα" }).click();
    await expect(page).toHaveURL(/\/learn\/first$/);
    // The page of the models knows the same way.
    await page.goto(new URL("/settings/models", own.url).href);
    await page.getByRole("link", { name: "Ψάξε για μοντέλα" }).click();
    await expect(page).toHaveURL(/\/learn\/first$/);
  } finally {
    await fresh.close();
  }
});

test("a form says beside the field what is missing, in Greek, and sends nothing", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el" });
  const sent: string[] = [];
  page.on("request", (one) => {
    if (one.method() === "POST" && /\/(?:cron|mcp)/.test(one.url())) sent.push(one.url());
  });
  await signIn(page, `${origin()}/settings/jobs`, await web.anotherCode());
  await page.getByRole("button", { name: "Δες τις επόμενες φορές" }).click();
  for (const [field, says] of [
    ["Όνομα", "Γράψε ένα όνομα."],
    ["Πότε", "Γράψε πότε."],
    ["Τι λέει η δουλειά", "Γράψε τι θα λέει."],
  ] as const) {
    const box = page.getByRole("textbox", { name: field, exact: true });
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await expect(box).toHaveAccessibleDescription(new RegExp(says));
  }
  await page.getByRole("textbox", { name: "Όνομα", exact: true }).fill("Χάπια");
  await expect(page.getByText("Γράψε ένα όνομα.")).toHaveCount(0);
  await isAccessible(page);

  await page.goto(`${origin()}/settings/tools`);
  const name = page.getByRole("textbox", { name: "Όνομα", exact: true });
  const program = page.getByRole("textbox", { name: "Πρόγραμμα", exact: true });
  await name.fill("δικός μου");
  await page.getByRole("button", { name: "Πρόσθεσε τον διακομιστή" }).click();
  // Nobody is asked for a yes to something that cannot be done.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(name).toHaveAccessibleDescription(/Λατινικά γράμματα, ψηφία, - και ένα μόνο _/);
  await expect(program).toHaveAccessibleDescription(/Γράψε ποιο πρόγραμμα/);
  await name.fill("two__parts");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await name.fill("mine");
  await expect(name).not.toHaveAttribute("aria-invalid", "true");
  await program.fill("/usr/bin/true");
  await page.getByRole("button", { name: "Πρόσθεσε τον διακομιστή" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(sent).toEqual([]);
});

test("the overview says that no phone can come in, and how to open the way, without an address of the program", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el" });
  await signIn(page, `${origin()}/settings`, await web.anotherCode());
  const missing = page.getByRole("listitem").filter({ hasText: "Σύνδεση τηλεφώνου" });
  await expect(missing).toHaveCount(1);
  await expect(missing).toContainText("web --home-lan");
  await expect(page.getByRole("main")).not.toContainText("/api/v1/");
});
