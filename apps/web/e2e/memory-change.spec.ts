/** Correcting, forgetting and rebuilding a note through the real command, kernel and memory program (plan §9.1, H7, J2). Each act says what
 * goes and what stays, asks once, and says how it went only when the server has said so. */
import { writeNote } from "../../../packages/cli/test/support/notes.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;

test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  await writeNote(stage.shop, {
    rel: "10_episodic/forget-me.md",
    title: "Forget me",
    body: "The code word of the trial is Osprey.",
  });
  await writeNote(stage.shop, {
    rel: "10_episodic/keep.md",
    title: "Keep me",
    body: "The code word of the other trial is Heron.",
  });
  await writeNote(stage.shop, {
    rel: "10_episodic/changing.md",
    title: "Changing note",
    body: "The code word is Lark.",
  });
  await writeNote(stage.shop, {
    rel: "20_semantic/plan.md",
    title: "Launch plan",
    body: "The codename is Nightjar.",
    head: ["probation: yes"],
  });
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const main = (page: import("@playwright/test").Page) => page.getByRole("main");

/** Searches the words in the explorer; the search makes the program read the note files, as a person's search does. */
async function search(page: import("@playwright/test").Page, words: string): Promise<void> {
  await page.goto(`${origin()}/learn/memory`);
  await page.getByRole("textbox", { name: "What to look for" }).fill(words);
  await page.getByRole("combobox", { name: "How to search" }).selectOption("keyword");
  await page.getByRole("button", { name: "Search" }).click();
}

test.describe("forgetting a note", () => {
  test("says what goes and what stays, and the note is gone from the answers", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await search(page, "Osprey");
    await page.getByRole("button", { name: "Read it: Forget me" }).click();
    await page.getByRole("button", { name: "Forget this note" }).click();

    const dialog = page.getByRole("dialog");
    // What goes is said first; what stays is said with the time it stays.
    await expect(dialog).toContainText("The note file goes");
    await expect(dialog).toContainText("Copies of the ledger");
    await expect(dialog).toContainText("The harness does not delete them by itself");
    await expect(dialog).toContainText("It cannot be undone here");
    await isAccessible(page);
    await dialog.getByRole("button", { name: "Yes, forget this note" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Forgotten" })).toBeVisible();
    // Also in the list that was there before: nobody has to search again to see that it is gone.
    await expect(page.getByRole("region", { name: "Results" })).not.toContainText("Osprey");

    await search(page, "Osprey");
    await expect(main(page).getByText("Nothing you may see matches this")).toBeVisible();
    await expect(main(page)).not.toContainText("Osprey");
    await picture(page, "memory-forgotten", true);
  });

  test("a note that changed since the page read it is not forgotten, and the page says so", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await search(page, "Lark");
    await page.getByRole("button", { name: "Read it: Changing note" }).click();
    // The file changes after the page has read it: nothing is decided on the text that is gone.
    await writeNote(stage.shop, {
      rel: "10_episodic/changing.md",
      title: "Changing note",
      body: "The code word is Kestrel now.",
    });
    await page.getByRole("button", { name: "Forget this note" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, forget this note" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "This note changed since you looked at it." }),
    ).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Forgotten" })).toHaveCount(0);
    await search(page, "Kestrel");
    await expect(
      main(page)
        .getByRole("region", { name: "Results" })
        .getByRole("heading", { name: "Changing note" }),
    ).toBeVisible();
  });
});

test.describe("rebuilding the index", () => {
  test("is made again from the files, and what was decided stays decided", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory/inbox`, await web.anotherCode());
    const waiting = page.getByRole("region", { name: "Waiting for your yes" });
    await waiting.getByRole("button", { name: "Confirm: Launch plan" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm this note" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Confirmed" })).toBeVisible();

    await page.goto(`${origin()}/learn/memory`);
    await page.getByRole("button", { name: "Rebuild the index" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("The notes do not change");
    await expect(dialog).toContainText("what you confirmed or refused stays decided");
    await dialog.getByRole("button", { name: "Yes, rebuild the index" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "The index is rebuilt." }),
    ).toBeVisible();

    await search(page, "Nightjar");
    await expect(
      main(page)
        .getByRole("region", { name: "Results" })
        .getByRole("heading", { name: "Launch plan" }),
    ).toBeVisible();
    await page.goto(`${origin()}/learn/memory/inbox`);
    await expect(
      page.getByRole("region", { name: "Waiting for your yes" }).getByRole("heading", {
        name: "Launch plan",
      }),
    ).toHaveCount(0);
  });
});

test.describe("correcting a note", () => {
  test("sends the corrected text, and says what the server answered", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${origin()}/learn/memory`, await web.anotherCode());
    await search(page, "Heron");
    await page.getByRole("button", { name: "Read it: Keep me" }).click();
    await page.getByRole("button", { name: "Correct this note" }).click();
    const form = page.getByRole("form", { name: "Correct this note" });
    await expect(form.getByRole("textbox", { name: "The text" })).toHaveValue(
      "The code word of the other trial is Heron.",
    );
    await form
      .getByRole("textbox", { name: "The text" })
      .fill("The code word of the other trial is Kestrel.");
    await form.getByRole("button", { name: "Send the correction" }).click();
    // The answer says whether the corrected note is in force, or waits for the person's yes. A note of the day is in force at once.
    await expect(page.getByRole("status").filter({ hasText: "Corrected" })).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "The corrected note is in force now." }),
    ).toBeVisible();
    await search(page, "Kestrel");
    await expect(
      main(page).getByRole("region", { name: "Results" }).getByRole("heading", { name: "Keep me" }),
    ).toBeVisible();
    await isAccessible(page);
    await fitsIn(page);
  });
});
