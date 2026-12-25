/**
 * The files of the project and of a run (plan §14 "file tree"), their pictures and their colors, and the monitor of the computer (H13). The files
 * stand in a real folder. stands in: the replay server, for a real model, which would cost money.
 */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { Workshop, writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let apart = "";
const SECRET = "TOKEN=value-that-nobody-reads-here";
const CODE = [
  "// A comment, and what follows it",
  'export const name = "κόσμε";',
  "",
  "/* two",
  'lines */ if (name === "") throw new Error(`no name`);',
  "\tconst wide = 1;\u200b",
].join("\n");
/** One point, as a picture of four kinds of bytes. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open();
  stage = Stage.in(shop);
  await shop.scene([writes("only-in-the-copy.md", "# Μόνο εδώ\n"), says(text("Έτοιμο."))]);
  mkdirSync(shop.inProject("src/βαθιά"), { recursive: true });
  writeFileSync(shop.inProject("src/main.ts"), CODE);
  writeFileSync(shop.inProject("src/βαθιά/σημείωση.txt"), "γεια\n");
  writeFileSync(shop.inProject("point.png"), PNG);
  writeFileSync(shop.inProject("broken.png"), Buffer.concat([PNG.subarray(0, 20), PNG]));
  writeFileSync(shop.inProject("not-a-picture.png"), "just words\n");
  writeFileSync(shop.inProject(".env"), SECRET);
  writeFileSync(shop.inProject("empty.txt"), "");
  symlinkSync("/etc", shop.inProject("way-out"));
  apart = await stage.begins("Γράψε σε αντίγραφο", "--mode", "worktree");
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id: apart })).state)
    .toMatch(/^(?:succeeded|partial)$/);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const tree = (page: Page) => page.getByRole("navigation", { name: "Folders" });

test("are shown folder by folder, and what nobody may read here says why", async ({ page }) => {
  await signIn(page, `${origin()}/work/files`, await web.anotherCode());
  await expect(page.getByText("Choose a file from the list to read it.")).toBeVisible();
  await expect(tree(page).getByText(/^\.env · holds secrets by its name/)).toBeVisible();
  await expect(tree(page).getByText(/^way-out · a link/)).toBeVisible();
  await expect(tree(page).getByRole("link", { name: /env|way-out/ })).toHaveCount(0);
  const names = await tree(page).locator("ul").first().locator("> li").allTextContents();
  expect(names[0]).toBe("src");
  expect(names.join()).not.toContain(".git,");

  await tree(page).getByRole("button", { name: "src" }).click();
  await tree(page).getByRole("button", { name: "βαθιά" }).click();
  await tree(page).getByRole("link", { name: "σημείωση.txt" }).click();
  await expect(page.getByRole("region", { name: "Text of src/βαθιά/σημείωση.txt" })).toContainText(
    "γεια",
  );
  await isAccessible(page);
  // The address names the file, so a link to it, a reload and "back" lead to it, with its folders open.
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 2, name: "src/βαθιά/σημείωση.txt" }),
  ).toBeVisible();
  await expect(tree(page).getByRole("link", { name: "σημείωση.txt" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await tree(page).getByRole("link", { name: "empty.txt" }).click();
  await expect(page.getByText("This file is empty.")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(
    "src/βαθιά/σημείωση.txt",
  );

  // Somebody writes the name of a file with secrets into the address.
  await page.goto(`${origin()}/work/files#file=.env`);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(SECRET);
});

test("of a run are those of the folder in which it works", async ({ page }) => {
  await signIn(page, `${origin()}/runs/${apart}`, await web.anotherCode());
  await page.getByRole("link", { name: "Its files" }).click();
  await tree(page).getByRole("link", { name: "only-in-the-copy.md" }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Μόνο εδώ" }),
  ).toBeVisible();
  await page.goto(`${origin()}/work/files`);
  await expect(tree(page).getByRole("link", { name: "point.png" })).toBeVisible();
  await expect(tree(page).getByText("only-in-the-copy.md")).toHaveCount(0);
});

test("a run that nobody has checked does not say that its checks passed", async ({ page }) => {
  await signIn(page, `${origin()}/`, await web.anotherCode());
  const last = page.getByRole("region", { name: "The last result and what proves it" });
  const alone = "Done. No program has checked it, so look at it yourself";
  await expect(last.getByText(alone)).toBeVisible();
  await expect(last.getByText(/checks? passed/)).toHaveCount(0);

  await last.getByRole("link", { name: "See the changes and the checks" }).click();
  await expect(page.getByText(alone).first()).toBeVisible();
  await page.getByRole("tab", { name: "Checks" }).click();
  const checks = page.getByRole("region", { name: "Checks" });
  await expect(checks.getByText("Whether it is right, only you can say")).toBeVisible();
  await expect(checks.getByText(/did not run/)).toHaveCount(0);
  // It has worked in a copy, so its changes are not in the project.
  await expect(page.getByText(/in the folder of the project/)).toHaveCount(0);
  await expect(page.getByText(/in the copy of this run, beside the project/)).toBeVisible();
});

test("have colors that change no sign of the text", async ({ page }) => {
  await signIn(page, `${origin()}/work/files#file=src/main.ts`, await web.anotherCode());
  const box = page.getByRole("region", { name: "Text of src/main.ts" });
  await expect(box.locator("td span.text-amber", { hasText: "export" })).toBeVisible();
  await expect(box.locator("td span.italic", { hasText: "lines */" })).toBeVisible();
  await expect(box.locator("td span.italic", { hasText: "if" })).toHaveCount(0);
  const lines = await box.locator("tbody tr td:last-child").allTextContents();
  // The sign without a width is written out, because nobody would see it. All others are as they were.
  expect(lines).toEqual(CODE.split("\n").map((line) => line.replace("\u200b", "⟨U+200B⟩")));
  await isAccessible(page);
  await picture(page, "files-wide-dark-en");
});

test("that are pictures are drawn, and a broken or a false one says so", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "light" });
  await signIn(page, `${origin()}/work/files#file=point.png`, await web.anotherCode());
  const frame = page.frameLocator("iframe");
  const drawn = frame.getByRole("img", { name: "point.png" });
  await expect(drawn).toBeAttached();
  expect(await drawn.evaluate((one: HTMLImageElement) => [one.naturalWidth, one.complete])).toEqual(
    [1, true],
  );
  await page.goto(`${origin()}/work/files#file=broken.png`);
  await expect(frame.getByText("Το αρχείο αρχίζει σαν εικόνα")).toBeVisible();
  await page.goto(`${origin()}/work/files#file=not-a-picture.png`);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
});

for (const [language, title] of [
  ["en", "Files"],
  ["el", "Αρχεία"],
] as const)
  test(`fit into a narrow window, ${language}`, async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await prefers(context, { language, theme: "light" });
    await signIn(page, `${origin()}/work/files#file=src/main.ts`, await web.anotherCode());
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.locator("tbody tr").first()).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `files-narrow-light-${language}`);
  });

test("the computer says how it is, only while somebody looks", async ({ page }) => {
  let asked = 0;
  page.on("request", (one) => {
    if (one.url().endsWith("/hardware/status")) asked += 1;
  });
  await signIn(page, origin(), await web.anotherCode());
  expect(asked).toBe(0);
  const button = page.getByRole("button", { name: "This computer" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "This computer" });
  const { machine } = await stage.shop.at.system.call("kernel.resource_status", {});
  const gigabytes = Math.round((machine.memory_total_bytes ?? 0) / (1 << 30));
  await expect(dialog.getByText(`${gigabytes} GB in all`)).toBeVisible();
  await expect(dialog.getByText(/^\d+ at work, at most \d+ at once/)).toBeVisible();
  await expect(dialog.getByText(/^(?:may run|waits:)/)).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(1);
  await isAccessible(page);
  await picture(page, "computer-wide-dark-en");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  const until = asked;
  await page.waitForTimeout(3_000);
  expect(asked).toBe(until);
});
