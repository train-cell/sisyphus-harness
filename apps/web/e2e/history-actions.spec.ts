/**
 * What a person can do with a run from its history (plan H13 "History", card M7.3#2): look at it, play its recording again, fork from a turn
 * with or without the files of that turn, and run its goal again. The runs, the files, the copy and the kernel are real; only the model
 * is played.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
/** Two files in two turns, in the project of the page. */
let written = "";
/** It went on with that conversation, and was held to one place. */
let held = "";
/** In another project. */
let elsewhere = "";
let project = "";

test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  const { system } = shop.at;
  const done = async (goal: string, ...words: string[]) => {
    const run_id = await stage.begins(goal, "--mode", "accept-edits", ...words);
    await expect
      .poll(async () => (await system.call("run.get", { run_id })).state)
      .toBe("succeeded");
    return run_id;
  };
  await shop.scene([says(text("Τίποτα εδώ."))]);
  elsewhere = await done("Κάτι σε άλλο έργο");
  await shop.scene([
    writes("β.txt", "δύο\n"),
    writes("γ.txt", "τρία\n", "c2"),
    says(text("Έγραψα δύο αρχεία.")),
  ]);
  project = shop.root;
  // A model of another computer is allowed too. So a run that stays on this one stays here because it was told to. Nobody asks that model.
  const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
  file.providers.push({
    ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
    models: [{ id: "big" }],
  });
  file.routing = { models: ["replay/replay-model", "far/big"], local_only: false };
  shop.models(file);
  written = await done("Γράψε δύο αρχεία");
  const usage = { dialect: "openai", prompt_tokens: 1_200, completion_tokens: 34 };
  await shop.modelSays([{ ...says(text("Συνέχισα.")), usage }]);
  held = await done("Συνέχισε με το ένα", "--continue", "--scope", "β.txt", "--local-only");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const open = async (page: Page, run: string, turn: number) =>
  signIn(
    page,
    `${new URL(web.url).origin}/history/run/${run}#turn=${turn}`,
    await web.anotherCode(),
  );
const lacks = { name: /^What the fork does not have$|^Τι δεν έχει η διακλάδωση$/ };
const withFiles = { name: /^The words and the files of this turn|^Τα λόγια και τα αρχεία/ };
const forkIt = { name: /^Fork from this turn…$|^Διακλάδωσε από αυτόν τον γύρο…$/ };

test("a fork with the words only says that the files moved on, and one with the files brings them into a copy", async ({
  page,
}) => {
  await open(page, written, 1);
  const main = page.getByRole("main");
  await expect(main.getByRole("radio", { name: /^The words only/ })).toBeChecked();
  await expect(main.getByRole("list", lacks)).toHaveText(
    "1 file had changes then, 2 now. The files are the ones of now.",
  );
  await main.getByRole("radio", withFiles).check();
  await expect(main.getByRole("list", lacks)).toHaveCount(0);
  await expect(main.getByText("Nothing is missing that the record knows of.")).toBeVisible();
  await expect(main.getByText("1 file is brought back in the copy to how it was.")).toBeVisible();

  await main.getByRole("button", forkIt).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/its own budget/)).toBeVisible();
  await expect(dialog.getByText(/The project does not change/)).toBeVisible();
  await dialog.getByRole("button", { name: "Make the new conversation" }).click();
  const place = main.getByText(/^Its files stand in /);
  await expect(place).toBeVisible();
  const folder =
    /^Its files stand in (.+), on the branch /.exec(await place.innerText())?.[1] ?? "";
  expect(readFileSync(join(folder, "β.txt"), "utf8")).toBe("δύο\n");
  expect(existsSync(join(folder, "γ.txt"))).toBe(false);
  expect(existsSync(join(project, "γ.txt"))).toBe(true);
  await picture(page, "fork-files-1440-dark-en", true);
});

test("the replay shows what the run said and did, and sends nothing that changes anything", async ({
  page,
}) => {
  await open(page, written, 1);
  const main = page.getByRole("main");
  // The page follows the record of the run as soon as it opens, and asks for a ticket for that.
  await expect(main.getByRole("heading", { level: 2, name: "Turn 1" })).toBeVisible();
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.push(`${request.method()} ${request.url()}`);
  });
  await main.getByRole("button", { name: "Replay the recording" }).click();
  await expect(main.getByText("The recording plays.")).toBeVisible();
  await expect(main.getByText("The recording has ended.")).toBeVisible();
  const recording = main.getByRole("region", { name: "What the recording shows" });
  await expect(recording.getByText("Έγραψα δύο αρχεία.")).toBeVisible();
  // In the order of the run, in the words of its tools. `innerText` leaves out what the page has not painted yet, because it is outside of
  // the window (`on-demand` in the theme), so each step is looked for as such, and the order is the one of the document.
  for (const step of ["write β.txt", "write γ.txt"])
    await expect(recording.getByText(step, { exact: true }).first()).toBeVisible();
  const said = (await recording.textContent()) ?? "";
  expect(said.indexOf("β.txt")).toBeGreaterThan(-1);
  expect(said.indexOf("γ.txt")).toBeGreaterThan(said.indexOf("β.txt"));
  expect(said.indexOf("Έγραψα δύο αρχεία.")).toBeGreaterThan(said.indexOf("γ.txt"));
  await expect(main.getByText(/^Recording: (\d+) of \1 events shown$/)).toBeVisible();
  expect(sent).toEqual([]);
  await picture(page, "replay-1440-dark-en", true);
});

test("a step in time leads to its tokens and its error of counting, and from a tool to what it was asked and what came back", async ({
  page,
}) => {
  await signIn(
    page,
    `${new URL(web.url).origin}/history/trace/${written}`,
    await web.anotherCode(),
  );
  const table = page.getByRole("main").getByRole("region", { name: "Table of the spans" });
  /** The details of the second step with this name: the one of turn 2. */
  const opened = async (name: string) => {
    const step = table.getByRole("rowheader", { name }).nth(1).locator("details");
    await step.locator("summary").click();
    await expect(step.locator("pre")).toContainText('"turn_index": 2');
    return step;
  };
  await expect((await opened("harness.llm.call")).locator("pre")).toContainText(
    /"prompt_tokens": /,
  );
  const counted = await opened("harness.tokenizer.count");
  await expect(counted.locator("pre")).toContainText(/"predicted_tokens": \d+/);
  await counted.getByRole("link", { name: "What the model had in turn 2" }).click();
  await expect(page).toHaveURL(new RegExp(`/history/run/${written}#turn=2$`));
  for (const name of ["Tokens by part", "Hooks", "Shortening"])
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();

  await page.goBack();
  const tool = await opened("harness.tool.exec");
  // The step itself has no word of the person and none of a file.
  await expect(tool.locator("pre")).not.toContainText("τρία");
  await tool.getByRole("link", { name: "What was asked and what came back" }).click();
  await expect(page).toHaveURL(new RegExp(`/runs/${written}$`));
  await expect(page.getByRole("main").getByText("γ.txt").first()).toBeVisible();
});

test("a run of another project is not run again in this one", async ({ page }) => {
  await open(page, elsewhere, 1);
  const main = page.getByRole("main");
  await expect(main.getByText(/^This run belongs to another project\./)).toBeVisible();
  await expect(main.getByRole("button", { name: "Run again…" })).toHaveCount(0);
});

test("run again says what the new run does not take over, holds it to this computer, and leads to it", async ({
  page,
}) => {
  await open(page, held, 1);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Run again…" }).click();
  const dialog = page.getByRole("dialog");
  for (const line of [
    /^Mode: Edit\./,
    /^It has the usual limits, checks and skills/,
    /held to these places: β\.txt\. The new one is not held to them/,
    /^The first run went on with a conversation/,
    /^The first run worked with replay\/replay-model/,
    /only models on this computer/,
    /It costs money or time\. The first run took .+ The first run used 1,234 tokens\./,
  ])
    await expect(dialog.getByText(line)).toBeVisible();
  await isAccessible(page);
  await picture(page, "again-1440-dark-en");
  await stage.shop.modelSays([says(text("Από την αρχή."))]);
  await dialog.getByRole("button", { name: "Start the new run" }).click();
  await main.getByRole("link", { name: "Open the new run" }).click();
  await expect(page).toHaveURL(/\/runs\/run-/);
  const run_id = /\/runs\/([^/#?]+)/.exec(page.url())?.[1] ?? "";
  const { system } = stage.shop.at;
  const [other, first, second] = await Promise.all(
    [written, held, run_id].map(
      async (one) => (await system.call("run.get", { run_id: one })).contract,
    ),
  );
  expect(second).toMatchObject({
    goal: "Συνέχισε με το ένα",
    mode: "accept_edits",
    project: { root: project },
    privacy: { local_only: true },
    editable_scope: ["."],
  });
  expect(second?.session_id).not.toBe(first?.session_id);
  // Nothing else holds a run to this computer here.
  expect([other?.privacy.local_only, first?.privacy.local_only]).toEqual([false, true]);
});

test("the turn leads to its figures and to the steps of the run in time", async ({ page }) => {
  await open(page, written, 2);
  const main = page.getByRole("main");
  await expect(main.getByRole("region", { name: "Tokens by part" })).toBeVisible();
  await main.getByRole("button", { name: "What the model had in this turn" }).click();
  await expect(main.getByRole("region", { name: "Tokens by part" })).toBeFocused();
  await expect(page).toHaveURL(/#turn=2$/);
  await main.getByRole("link", { name: "The steps in time" }).click();
  await expect(page).toHaveURL(new RegExp(`/history/trace/${written}$`));
  // The steps that the program itself wrote down for this run: its turns, its requests and its tools.
  const table = main.getByRole("region", { name: "Table of the spans" });
  await expect(table.getByRole("row", { name: /^harness\.llm\.call/ })).toHaveCount(3);
  await expect(
    main.getByText(/^1 step has no step above it|steps have no step above them/),
  ).toHaveCount(0);
});

test("the receipt says what the requests were for, and never shows as zero what nobody measured", async ({
  page,
}) => {
  // watches: the numbers of the receipt, which come late for a long run. The real answer goes on when the test has looked.
  let goOn = () => {};
  const looked = new Promise<void>((done) => {
    goOn = done;
  });
  await page.route("**/api/v1/runs/*/costs", async (route) => {
    await looked;
    await route.continue();
  });
  await open(page, written, 1);
  const main = page.getByRole("main");
  await expect(main.getByText(/Repeated context is what the server of the model/)).toBeVisible();
  const receipt = main.getByRole("region", { name: "Requests by what they were for" });
  await expect(receipt).toHaveCount(0);
  goOn();
  // The played model does not say how many tokens it took.
  await expect(receipt.getByRole("row", { name: /^Useful work/ })).toHaveText(
    /^Useful work3not measured(?:< 0\.1|[\d.]*[1-9][\d.]*) s$/,
  );
  await expect(receipt.getByRole("row", { name: /^Repeated context/ })).toHaveText(
    "Repeated contextnot measured",
  );
  for (const duty of ["Planning", "Retries", "Checks by a model", "Learning"])
    await expect(receipt.getByRole("row", { name: new RegExp(`^${duty}`) })).toHaveText(
      `${duty}none`,
    );
  await expect(main.getByText(/^Time to the first word: /)).toBeVisible();
  await expect(main.getByText(/\b(?<![.\d])0 s\b/)).toHaveCount(0);
  await expect(main.getByText(/^Useful work: replay\/replay-model\./)).toBeVisible();
  await expect(main.getByText("Loading…")).toHaveCount(0);
});

/** Words that go on in the next line without a sign. */
const brokenWords = (place: Locator) =>
  place.locator("table").evaluate((table) => {
    const broken: string[] = [];
    const texts = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
    while (texts.nextNode())
      for (const { 0: word, index } of (texts.currentNode.textContent ?? "").matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(texts.currentNode, index);
        range.setEnd(texts.currentNode, index + word.length);
        if (new Set([...range.getClientRects()].map(({ top }) => top)).size > 1) broken.push(word);
      }
    return broken;
  });

const SIZES = [
  { width: 320, theme: "light", language: "el" },
  { width: 390, theme: "dark", language: "el" },
  { width: 768, theme: "dark", language: "en" },
  { width: 1440, theme: "light", language: "el" },
] as const;

test("the four actions fit and are accessible at every size, with the recording and the files of the fork", async ({
  browser,
}) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await open(page, written, 1);
    const main = page.getByRole("main");
    await main.getByRole("radio", withFiles).check();
    await main
      .getByRole("button", { name: /^Replay the recording$|^Ξαναπαίξε την καταγραφή$/ })
      .click();
    await expect(main.getByText(/The recording has ended|Η καταγραφή τελείωσε/)).toBeVisible();
    const receipt = main.getByRole("region", { name: /^Requests by what|^Τα αιτήματα με/ });
    expect(await brokenWords(receipt)).toEqual([]);
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `actions-${width}-${theme}-${language}`, true);
    await context.close();
  }
});
