/** The memory explorer and the confirmation inbox through the real command, kernel and memory program (plan §9.1, H7, §14). */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { projectIdOf, writeNote } from "../../../packages/cli/test/support/notes.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let project = "";

test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  // A project with one commit, where the page begins: the notes belong to it.
  await shop.scene([says(text("Γεια."))]);
  project = await projectIdOf(shop);
  // Notes of a run and of the person, in force at once: episodic ones are searched as soon as they are written.
  await writeNote(shop, {
    rel: "10_episodic/dyn.md",
    title: "Θύρα του API",
    body: "Η θύρα του API είναι 8080 και δεν αλλάζει.",
  });
  await writeNote(shop, {
    rel: "10_episodic/db.md",
    title: "Database backups",
    body: "The nightly backup of the database runs at three in Frankfurt.",
  });
  // A note of a program, not of the person: it must never be called a word of the person.
  mkdirSync(join(shop.at.home, "memory", "10_episodic"), { recursive: true });
  writeFileSync(
    join(shop.at.home, "memory", "10_episodic", "cron.md"),
    `---\nid: note-cron\nproject: ${project}\norigin: cron_run\nvalid_from: 2026-12-01T10:00:00.000Z\ntitle: Νυχτερινός έλεγχος\n---\nΟ νυχτερινός έλεγχος πέρασε χωρίς σφάλματα.\n`,
  );
  // A semantic note waits for a yes (probation). A private one and one that asks to stay away from the AI never show.
  // A semantic note waits for the person's yes: its file says so.
  await writeNote(shop, {
    rel: "20_semantic/plan.md",
    title: "Launch plan",
    body: "The codename is Nightjar.",
    head: ["probation: yes"],
  });
  await writeNote(shop, {
    rel: "20_semantic/retired.md",
    title: "Retired idea",
    body: "Maybe a second codename, later.",
    head: ["probation: yes"],
  });
  await writeNote(shop, {
    rel: "20_semantic/private/budget.md",
    title: "Budget",
    body: "Nightjar budget for the year.",
  });
  await writeNote(shop, {
    rel: "10_episodic/tag.md",
    title: "Rollout",
    body: "Nightjar rollout date, #noai",
  });
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;

/**
 * The inbox lists the index, and the memory program fills the index when it reads the files. The probation route reads them first now
 * (R12), so a fresh start lists what waits; this helper is still used by the tests that set up their notes with a search first.
 */
async function readFiles(page: Page): Promise<void> {
  const token = await page.evaluate(() => localStorage.getItem("token") ?? "");
  const looked = await page.request.get(
    `${origin()}/api/v1/memory/search?${new URLSearchParams({ project_id: project, q: "Nightjar", mode: "keyword", limit: "5" })}`,
    { headers: { "x-csrf-token": token } },
  );
  expect(looked.status()).toBe(200);
}
const main = (page: import("@playwright/test").Page) => page.getByRole("main");

test.describe("the memory explorer", () => {
  test("finds a note by words, says why it ranked and shows its place, date and source", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await expect(page.getByRole("heading", { level: 1, name: "Memory" })).toBeVisible();
    await page.getByRole("textbox", { name: "What to look for" }).fill("θύρα API");
    await page.getByRole("combobox", { name: "How to search" }).selectOption("keyword");
    await page.getByRole("button", { name: "Search" }).click();

    const results = page.getByRole("region", { name: "Results" });
    await expect(results.getByRole("heading", { level: 3, name: "Θύρα του API" })).toBeVisible();
    await expect(results).toContainText("10_episodic/dyn.md");
    await expect(results).toContainText("Why it ranked");
    await expect(results).toContainText("%");
    await expect(results).toContainText("1 Dec 2026");
    await isAccessible(page);
    await fitsIn(page);
  });

  test("says that the search by meaning is not on, with the reason, and still searches by words", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await page.getByRole("textbox", { name: "What to look for" }).fill("database");
    await page.getByRole("combobox", { name: "How to search" }).selectOption("hybrid");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(main(page).getByText("The search by meaning is not on")).toBeVisible();
    await expect(main(page).getByRole("region", { name: "Results" })).toContainText(
      "Database backups",
    );
  });

  test("never shows a private note or a note that asks to stay away from the AI", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await page.getByRole("textbox", { name: "What to look for" }).fill("Nightjar");
    await page.getByRole("combobox", { name: "How to search" }).selectOption("keyword");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(main(page).getByText("Nothing you may see matches this")).toBeVisible();
    await expect(main(page)).not.toContainText("budget");
    await expect(main(page)).not.toContainText("Rollout");
  });

  test("a note of a program is called what it is, never a word of the person", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await page.getByRole("textbox", { name: "What to look for" }).fill("νυχτερινός έλεγχος");
    await page.getByRole("combobox", { name: "How to search" }).selectOption("keyword");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByRole("button", { name: "Read it: Νυχτερινός έλεγχος" }).click();
    const note = page.getByRole("region", { name: "The note" });
    // The name and the value of each fact are two elements of a list: the value is checked on its own.
    await expect(note.locator("dd", { hasText: "a program (cron_run)" })).toHaveCount(1);
    await expect(note.locator("dd", { hasText: /\byou\b/ })).toHaveCount(0);
  });
});

test.describe("the confirmation inbox", () => {
  test("confirms a waiting note, and then it is in the answers", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await readFiles(page);
    await page.goto(`${origin()}/learn/memory/inbox`);
    const waiting = page.getByRole("region", { name: "Waiting for your yes" });
    await expect(waiting).toContainText("Launch plan");
    await expect(waiting).toContainText("20_semantic/plan.md");
    await waiting.getByRole("button", { name: "Confirm: Launch plan" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("It will be used in answers");
    await dialog.getByRole("button", { name: "Confirm this note" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Confirmed" })).toBeVisible();
    // The row of the note is gone; the line that says what was done stays in the same place.
    await expect(waiting.getByRole("heading", { level: 3, name: "Launch plan" })).toHaveCount(0);

    await page.goto(`${origin()}/learn/memory`);
    await page.getByRole("textbox", { name: "What to look for" }).fill("Nightjar");
    await page.getByRole("combobox", { name: "How to search" }).selectOption("keyword");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(
      main(page)
        .getByRole("region", { name: "Results" })
        .getByRole("heading", { name: "Launch plan" }),
    ).toBeVisible();
    await expect(main(page)).not.toContainText("budget");
  });

  test("refuses a waiting note only with a reason, and the note goes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await readFiles(page);
    await page.goto(`${origin()}/learn/memory/inbox`);
    const waiting = page.getByRole("region", { name: "Waiting for your yes" });
    await expect(waiting).toContainText("Retired idea");
    await waiting.getByRole("button", { name: "Refuse: Retired idea" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Refuse this note" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Write why");
    await dialog.getByRole("textbox", { name: "Why" }).fill("Not for this project.");
    await dialog.getByRole("button", { name: "Refuse this note" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Refused" })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Waiting for your yes" }).getByRole("heading", {
        name: "Retired idea",
      }),
    ).toHaveCount(0);
    await picture(page, "memory-inbox-refused", true);
  });
});

test("a hit says why it ranked in Greek on the Greek page", async ({ page, context }) => {
  await prefers(context, { language: "el" });
  const origin = new URL(web.url).origin;
  await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
  await page.getByRole("textbox", { name: "Τι ψάχνεις" }).fill("θύρα");
  await page.getByRole("button", { name: "Ψάξε" }).click();
  const results = page.getByRole("region", { name: "Αποτελέσματα" });
  await expect(results).toContainText("Λόγος: οι λέξεις όπως γράφτηκαν");
  await expect(results).not.toContainText("the words as they were typed");
});

test("a note that changed since it was read is not confirmed, and is shown again with its new text", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const origin = new URL(web.url).origin;
  await writeNote(stage.shop, {
    rel: "20_semantic/changing.md",
    title: "Changing plan",
    body: "The plan says Heron.",
    head: ["probation: yes"],
  });
  await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
  await readFiles(page);
  await page.goto(`${origin}/learn/memory/inbox`);
  const waiting = page.getByRole("region", { name: "Waiting for your yes" });
  await expect(waiting.getByRole("heading", { level: 3, name: "Changing plan" })).toBeVisible();
  // The note changes after the page has read it; the search makes the program read the file again.
  await writeNote(stage.shop, {
    rel: "20_semantic/changing.md",
    title: "Changing plan",
    body: "The plan says Lark.",
    head: ["probation: yes"],
  });
  await readFiles(page);
  await waiting.getByRole("button", { name: "Confirm: Changing plan" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm this note" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "This note changed since you looked at it." }),
  ).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Confirmed" })).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "Leave it as it is" }).click();
  await waiting.getByRole("button", { name: "Read it: Changing plan" }).click();
  await expect(waiting).toContainText("The plan says Lark.");
});

test.describe("a fresh start", () => {
  let fresh: Stage;
  let freshWeb: Web;
  test.beforeAll(async () => {
    fresh = await Stage.open();
    await fresh.shop.scene([says(text("Γεια."))]);
    await writeNote(fresh.shop, {
      rel: "20_semantic/fresh.md",
      title: "Fresh note",
      body: "A note that waits.",
      head: ["probation: yes"],
    });
    freshWeb = await fresh.web();
  });
  test.afterAll(() => fresh.close());

  test("lists what waits before anybody has searched", async ({ page, context }) => {
    // The list reads the index, which the memory program fills when it reads the files. The probation route asks the program
    // to read them first, as a search does (packages/bff/src/routes/surfaces.ts).
    await prefers(context, { language: "en" });
    const address = new URL(freshWeb.url).origin;
    await signIn(page, `${address}/learn/memory/inbox`, await freshWeb.anotherCode());
    await expect(page.getByRole("region", { name: "Waiting for your yes" })).toContainText(
      "Fresh note",
    );
  });
});

test("the yes is for the text that is on the page, also when the list has a newer digest", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const origin = new URL(web.url).origin;
  await writeNote(stage.shop, {
    rel: "20_semantic/two-readings.md",
    title: "Two readings",
    body: "The plan says Swift.",
    head: ["probation: yes"],
  });
  await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
  await readFiles(page);
  // The page reads the list and the text apart. Here the text is an older one, as it is when its renewal has failed.
  const older = "a".repeat(64);
  await page.route(/\/api\/v1\/memory\/note\?/, async (route) => {
    const answer = await route.fetch();
    const all = await answer.json();
    all.data.body = "The plan says Heron.";
    all.data.note.content_sha256 = older;
    await route.fulfill({ response: answer, json: all });
  });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/approve"))
      sent.push(request.postDataJSON().content_sha256);
  });
  await page.goto(`${origin}/learn/memory/inbox`);
  const waiting = page.getByRole("region", { name: "Waiting for your yes" });
  await waiting.getByRole("button", { name: "Read it: Two readings" }).click();
  await expect(waiting).toContainText("The plan says Heron.");
  await waiting.getByRole("button", { name: "Confirm: Two readings" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm this note" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "This note changed since you looked at it." })
      .first(),
  ).toBeVisible();
  expect(sent).toEqual([older]);
  await expect(page.getByRole("status").filter({ hasText: "Confirmed" })).toHaveCount(0);
});

test("while the notes that wait cannot be read, the memory page does not say that there is none", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  const origin = new URL(web.url).origin;
  await page.route(/\/api\/v1\/memory\/probation\?/, (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, error: { code: "ERR_UNAVAILABLE", message: "gone" } },
    }),
  );
  await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
  await expect(page.getByText("The notes that wait for your yes could not be read.")).toBeVisible();
  await expect(main(page)).not.toContainText("No note waits");
});
