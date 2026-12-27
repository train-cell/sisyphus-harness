/** The history of this computer: the list of runs, its filters, and the search of words (plan H13 "History"). The runs are real; only the model is played. */
import { parse } from "node:path";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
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
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const historyUrl = (hash = "") => `${origin()}/history${hash}`;
const endsField = (page: Page) => page.getByRole("combobox", { name: /Πώς τελείωσε|How it ended/ });
const wordsField = (page: Page) => page.getByRole("textbox", { name: /^(?:Λέξεις|Words)$/ });
const fromField = (page: Page) => page.getByRole("textbox", { name: /^(?:Από|From)$/ });
const showButton = (page: Page) =>
  page.getByRole("button", { name: /Δείξε αυτές τις εκτελέσεις|Show these runs/ });

test.describe("the list of runs", () => {
  test("keeps its filters in the address after a reload", async ({ page }) => {
    // The run must have ended before the list is read: the page reads the list once and does not wait for a run to end.
    // So the run is not detached here, and the command returns when the run has ended.
    const ended = await stage.shop.cli(["run", "Διόρθωσε το README του δοκιμαστικού έργου"]);
    expect(ended.exit).toBe(0);
    await signIn(page, historyUrl(), await web.anotherCode());
    await endsField(page).selectOption("succeeded");
    await showButton(page).click();
    await expect(page).toHaveURL(/#ends=succeeded$/);
    await page.reload();
    await expect(endsField(page)).toHaveValue("succeeded");
    await expect(
      page.getByRole("main").getByRole("link", { name: /Διόρθωσε το README/ }),
    ).toBeVisible();

    // Another way of ending leaves this run out, and the page says that nothing matches.
    await endsField(page).selectOption("cancelled");
    await showButton(page).click();
    await expect(page).toHaveURL(/#ends=cancelled$/);
    await expect(
      page.getByRole("main").getByText(/Καμία εκτέλεση δεν ταιριάζει|No run matches these filters/),
    ).toBeVisible();
  });

  test("sends Greek words without their accents, keeps them, and says when no conversation has them", async ({
    page,
  }) => {
    // Nobody has said these words in any run of this file.
    await signIn(page, historyUrl(), await web.anotherCode());
    await wordsField(page).fill("ξαναγραψα την περιγραφη");
    await showButton(page).click();
    await expect(page).toHaveURL(/#words=/);
    await expect(wordsField(page)).toHaveValue("ξαναγραψα την περιγραφη");
    await expect(
      page.getByRole("main").getByText(/Καμία συνομιλία|No conversation has these words/),
    ).toBeVisible();
  });

  test("says when a day is wrong and when nothing matches the words", async ({ page }) => {
    await signIn(page, historyUrl(), await web.anotherCode());
    await fromField(page).fill("2026-02-31");
    await showButton(page).click();
    await expect(page).not.toHaveURL(/from=/);
    await expect(
      page.getByRole("alert").filter({ hasText: /Γράψε τη μέρα|Write the day/ }),
    ).toBeVisible();
    await fromField(page).fill("");
    await wordsField(page).fill("λέξη που δεν υπάρχει πουθενά");
    await showButton(page).click();
    await expect(
      page.getByRole("main").getByText(/Καμία συνομιλία|No conversation has these words/),
    ).toBeVisible();
  });
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "light", language: "en" },
  { width: 1440, theme: "dark", language: "el" },
] as const;

test("every page of history fits and is accessible at every size", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, historyUrl(), await web.anotherCode());
    await expect(endsField(page)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `history-${width}-${theme}-${language}`, true);
    await context.close();
  }
});

test("an example day in a hint stays on one line at 768 px", async ({ browser }) => {
  const context = await browser.newContext();
  await prefers(context, { theme: "light", language: "en" });
  const page = await context.newPage();
  await page.setViewportSize({ width: 768, height: 900 });
  await signIn(page, historyUrl(), await web.anotherCode());
  await expect(endsField(page)).toBeVisible();
  // Every example day is measured: a day that breaks at its hyphen is on two lines, and has two boxes.
  const boxes = await page.evaluate(() => {
    const found: number[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      const match = /2026[-\u2011]12[-\u2011]23/.exec(text);
      if (match === null) continue;
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      found.push(range.getClientRects().length);
    }
    return found;
  });
  expect(boxes.length).toBeGreaterThan(0);
  expect(boxes).toEqual(boxes.map(() => 1));
  await context.close();
});

test("a hit marks the word that was found, and the page says what is searched", async ({
  page,
}) => {
  // A conversation of its own with the word, so that the test does not need the runs of the other tests. The run is real and its goal
  // has no such word. The one entry with the word is written by the kernel's own call.
  await stage.shop.modelSays([says(text("Έγινε."))]);
  const run = await stage.begins("Γράψε μια σύντομη απάντηση");
  const told = () => stage.shop.at.system.call("run.get", { run_id: run });
  // It has ended before the next test: a run that still works would take the answer that the model has for that one.
  await expect.poll(async () => (await told()).state).toBe("succeeded");
  const { session_id } = await told();
  await stage.shop.at.system.call("ledger.append_entry", {
    entry_id: "entry-hit-marks",
    session_id,
    turn_index: 50,
    role: "assistant",
    body: "Γεια σου, ξαναπές το.",
    command_id: "cmd-hit-marks",
  });
  await signIn(page, historyUrl(), await web.anotherCode());
  await wordsField(page).fill("γεια");
  await showButton(page).click();
  const main = page.getByRole("main");
  await expect(
    main.getByText(/What is searched: the words said in the conversations|Τι ψάχνουμε: τα λόγια/),
  ).toBeVisible();
  await expect(main.locator("mark").first()).toHaveText("Γεια");
  // Who said it and in which project, by its name and not by an ID.
  const { name: project } = parse(stage.shop.root);
  await expect(main.getByText(`${project} · the agent · `).first()).toBeVisible();
  await picture(page, "history-hit-marks-1440-dark-en");
  // The place leads to the runs of its conversation, and to no other run.
  await main
    .getByRole("listitem")
    .filter({ hasText: "ξαναπές το" })
    .getByRole("link", { name: "The runs of this conversation" })
    .click();
  await expect(main.getByRole("heading", { name: "The runs of one conversation" })).toBeVisible();
  const found = main.locator('a[href*="/history/run/"]');
  await expect(found).toHaveCount(1);
  await expect(found).toHaveAttribute("href", new RegExp(`/history/run/${run}$`));
});

test("the words of a real run are found without their accents, by who said them, and lead to that run", async ({
  page,
  context,
}) => {
  await stage.shop.modelSays([says(text("Τη φύτεψα.")), says(text("Πότισα."))]);
  // The other one is in a conversation of its own, so it does not belong into the list of the first.
  for (const goal of ["Φύτεψε μια λεμονιά στον κήπο", "Πότισε τα λουλούδια"])
    expect((await stage.shop.cli(["run", goal])).exit).toBe(0);
  await signIn(page, historyUrl("#words=λεμονια"), await web.anotherCode());
  const main = page.getByRole("main");
  const hit = main.getByRole("listitem").filter({ hasText: "Φύτεψε μια λεμονιά στον κήπο" });
  await expect(hit).toHaveCount(1);
  await expect(hit.locator("mark")).toHaveText("λεμονιά");
  await expect(hit).toContainText(" · you · ");
  await prefers(context, { language: "el" });
  await page.reload();
  await expect(hit).toContainText(" · εσύ · ");
  await prefers(context, { language: "en" });
  await page.reload();
  await hit.getByRole("link", { name: "The runs of this conversation" }).click();
  await expect(main.locator('a[href*="/history/run/"]')).toHaveText(/^Φύτεψε μια λεμονιά/);
});

test("the list names the project and the time of each run, and a project is chosen by its name", async ({
  page,
}) => {
  await stage.begins("Ένα βήμα με όνομα έργου");
  await signIn(page, historyUrl(), await web.anotherCode());
  const main = page.getByRole("main");
  const { name: project } = parse(stage.shop.root);
  const row = main.getByRole("link", { name: /^Ένα βήμα με όνομα έργου/ });
  await expect(row).toContainText(`${project} · ${new Date().getDate()} `);
  const choice = main.getByRole("combobox", { name: "Project" });
  await choice.selectOption({ label: project });
  await showButton(page).click();
  await expect(page).toHaveURL(/#project=/);
  await expect(row).toBeVisible();
  // A project that this computer does not know has no runs, and the form still says which one it is.
  await page.goto(historyUrl("#project=nobody"));
  await expect(choice).toHaveValue("nobody");
  await expect(main.getByText("No run matches these filters")).toBeVisible();
});

test("a run opens with the keys alone, and the place that has the focus is seen", async ({
  page,
}) => {
  // A run of its own, so that the list has a row to reach whatever the other tests did.
  await stage.begins("Ένα ακόμη βήμα");
  await signIn(page, historyUrl(), await web.anotherCode());
  const run = page.getByRole("main").locator('a[href*="/history/run/"]').first();
  await tabTo(page, run);
  const seen = await run.evaluate((element) => {
    const style = getComputedStyle(element);
    return style.outlineStyle !== "none" || style.boxShadow !== "none";
  });
  expect(seen).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/history\/run\//);
});

test("the text of the list is twice as large and still fits, with no side scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, historyUrl(), await web.anotherCode());
  await expect(endsField(page)).toBeVisible();
  // The root text size is set in the page itself: the policy of the page forbids a stylesheet that the test would add.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const size = await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
  expect(size).toBeGreaterThanOrEqual(30);
  await fitsIn(page);
  // What is chosen in a field is read whole.
  const cut = await page
    .getByRole("main")
    .locator("select")
    .evaluateAll((fields) =>
      (fields as HTMLSelectElement[])
        .map((field) => {
          const { font, paddingLeft } = getComputedStyle(field);
          const text = field.selectedOptions[0]?.text ?? "";
          const pen = document.createElement("canvas").getContext("2d");
          if (pen === null) throw new Error("this browser cannot measure a text");
          pen.font = font;
          return {
            text,
            over: pen.measureText(text).width + 2 * parseFloat(paddingLeft) - field.clientWidth,
          };
        })
        .filter(({ over }) => over > 0),
    );
  expect(cut).toEqual([]);
  await picture(page, "list-200-dark-en");
});

test("with reduced motion nothing on the list is moving", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, historyUrl(), await web.anotherCode());
  await expect(endsField(page)).toBeVisible();
  const moving = await page.evaluate(
    () => document.getAnimations().filter((one) => one.playState === "running").length,
  );
  expect(moving).toBe(0);
});

test("the list of runs leads to the monitor of this computer, and opens that one", async ({
  page,
}) => {
  await signIn(page, historyUrl(), await web.anotherCode());
  const name = /^This computer$|^Αυτός ο υπολογιστής$/;
  await page.getByRole("main").getByRole("button", { name }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  // The monitor asks the kernel every two seconds while it is open. It is closed here, so that no question is left open for the teardown.
  await dialog.getByRole("button", { name: /^Close$|^Κλείσιμο$/ }).click();
  await expect(dialog).toBeHidden();
});
