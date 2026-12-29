/** One real run from both sides: the page and the terminal decide about the same question and see the same result (plan H14, P1). */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { bash } from "../../../packages/cli/test/support/workshop.ts";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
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
const file = () => readFileSync(stage.shop.inProject("a.txt"), "utf8");
const adds = (word: string) => [
  bash(`echo ${word} >> a.txt`, "c1"),
  says(text(`Πρόσθεσα: ${word}.`)),
];

/** A run that asks whether it may add a word to a file. */
async function asks(word: string): Promise<string> {
  await stage.shop.modelSays(adds(word));
  const run = await stage.begins(
    `Πρόσθεσε στο a.txt τη λέξη ${word}`,
    "--check",
    `grep ${word} a.txt`,
  );
  await stage.shop.questionCode();
  return run;
}
const card = (page: Page) => page.getByRole("article");
const allow = (page: Page) => card(page).getByRole("button", { name: "Allow once" });
const state = (page: Page, words: string | RegExp) =>
  page.locator("main p", { hasText: words }).first();
const focus = (page: Page) => page.locator(":focus");
const DONE = "Done, and the checks passed";

async function opens(page: Page, run: string): Promise<void> {
  await signIn(page, `${origin()}/runs/${run}`, await web.anotherCode());
}
async function another(browser: Browser, run: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await opens(page, run);
  return page;
}
/** The receipt as the terminal shows it, and as the page gets it. */
async function receipts(page: Page, run: string): Promise<readonly [unknown, unknown]> {
  const said = await stage.shop.cli(["review", run, "--json"]);
  const token = await page.evaluate(() => localStorage.getItem("token") ?? "");
  const answer = await page.request.get(`${origin()}/api/v1/runs/${run}/receipt`, {
    headers: { "x-csrf-token": token },
  });
  const { data } = (await answer.json()) as { data: { receipt: unknown } };
  return [(said.json() as { run: { receipt: unknown } }).run.receipt, data.receipt];
}

test("nothing waits only when every list has come, and one that did not come is named", async ({
  page,
}) => {
  await signIn(page, origin(), await web.anotherCode());
  // stands in: a line to the server that is slow, and then one that breaks, for the lists that are not about runs.
  let isBroken = false;
  const { promise: later, resolve: goesOn } = Promise.withResolvers<void>();
  await page.route(/\/api\/v1\/(?:evolve\/queue|memory\/probation)/, async (route) => {
    if (isBroken) return route.abort();
    await later;
    await route.continue();
  });
  const nothing = page.getByText("Nothing waits for you");
  const content = page.getByRole("main");
  const answered = page.waitForResponse(/\/api\/v1\/approvals/);
  await page.goto(`${origin()}/review`);
  await (await answered).finished();
  await page.waitForTimeout(300);
  await expect(nothing).toHaveCount(0);
  await expect(content.getByText("Loading…")).toBeVisible();
  goesOn();
  await expect(nothing).toBeVisible();

  isBroken = true;
  await page.reload();
  await expect(content.getByText("Some of this is missing")).toBeVisible();
  await expect(content.getByText("The changes of the harness did not come")).toBeVisible();
  await expect(content.getByText("The notes did not come")).toBeVisible();
  await expect(nothing).toHaveCount(0);
});

/** Begins a task on the page, in the mode that the page has chosen, and gives the run. */
async function beginsHere(page: Page, words: string): Promise<string> {
  await signIn(page, origin(), await web.anotherCode());
  await page.getByRole("button", { name: "Begin" }).click();
  await page.getByRole("textbox", { name: "Task" }).fill(words);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/runs\/run-/);
  return page.url().split("/").at(-1) ?? "";
}

test.describe("a change of a file from a task of the page, which nobody began in a terminal", () => {
  test("is shown with its lines and allowed on the page, and the file changes", async ({
    page,
  }) => {
    writeFileSync(stage.shop.inProject("b.txt"), "ένα\nδύο\nτρία\n");
    const edits = [{ old: "δύο", text: "2" }];
    await stage.shop.modelSays([
      calls(call("e1", "edit"), args({ path: "b.txt", edits })),
      says(text("Άλλαξα το b.txt.")),
    ]);
    const run = await beginsHere(page, "Κάνε το δύο αριθμό");
    await expect(card(page)).toContainText("The run wants to change this file once");
    const lines = card(page).getByRole("region", { name: "Lines of b.txt" });
    await expect(lines).toContainText("- removed δύο");
    await expect(lines).toContainText("+ added 2");
    await expect(card(page).getByText("+1", { exact: true })).toBeVisible();
    // The yes is for this file alone, and nothing beside it says more.
    await expect(card(page)).not.toContainText("every file of the project");
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, "file-question");
    expect(readFileSync(stage.shop.inProject("b.txt"), "utf8")).toContain("δύο");
    await allow(page).click();
    await expect(focus(page)).toHaveText("Allowed once.");
    await expect(state(page, /^Done/)).toBeVisible();
    expect(readFileSync(stage.shop.inProject("b.txt"), "utf8")).toBe("ένα\n2\nτρία\n");
    const [there, here] = await receipts(page, run);
    expect(there).toMatchObject({ terminal_state: "succeeded" });
    expect(here).toEqual(there);
  });

  test("is allowed in a terminal, which shows the same lines", async ({ page }) => {
    await stage.shop.modelSays([
      calls(call("w1", "write"), args({ path: "νέο.txt", text: "καλή\nμέρα\n" })),
      says(text("Έγραψα το νέο.txt.")),
    ]);
    await beginsHere(page, "Γράψε ένα νέο αρχείο");
    await expect(card(page)).toContainText("νέο.txt");
    const said = await stage.shop.cli(["approve", await stage.shop.questionCode(), "--yes"]);
    expect(said.exit).toBe(0);
    expect(said.err).toMatch(/1 \+ καλή\n\s+2 \+ μέρα/u);
    await expect(page.getByText("Already answered in the terminal: allowed.")).toBeVisible();
    await expect(state(page, /^Done/)).toBeVisible();
    expect(readFileSync(stage.shop.inProject("νέο.txt"), "utf8")).toBe("καλή\nμέρα\n");
  });

  test("takes no yes before its lines are there, and says when they do not come", async ({
    page,
  }) => {
    // stands in: a line to the server that breaks, and then one that is slow.
    let isBroken = true;
    const { promise: later, resolve: goesOn } = Promise.withResolvers<void>();
    await page.route(/\/api\/v1\/approvals\/[^/]+\/files/, async (route) => {
      if (isBroken) return route.abort();
      await later;
      await route.continue();
    });
    await stage.shop.modelSays([
      calls(call("w3", "write"), args({ path: "αργά.txt", text: "x\n" })),
      says(text("Έγραψα το αργά.txt.")),
    ]);
    await beginsHere(page, "Γράψε αργά");
    await expect(card(page)).toContainText("The lines cannot be read now", { timeout: 40_000 });
    isBroken = false;
    await card(page).getByRole("button", { name: "Try again" }).click();
    await expect(card(page)).toContainText("Reading the lines of the change…");
    // The second in which no yes counts is over by then.
    await page.waitForTimeout(1_500);
    await expect(allow(page)).toHaveAttribute("aria-disabled", "true");
    goesOn();
    await expect(card(page).getByRole("region", { name: "Lines of αργά.txt" })).toBeVisible();
    await allow(page).click();
    await expect(focus(page)).toHaveText("Allowed once.");
    await expect(state(page, /^Done/)).toBeVisible();
    expect(existsSync(stage.shop.inProject("αργά.txt"))).toBe(true);
  });

  test("does not happen after a no", async ({ page }) => {
    await stage.shop.modelSays([
      calls(call("w2", "write"), args({ path: "όχι.txt", text: "x\n" })),
      says(text("Εντάξει, δεν το έγραψα.")),
    ]);
    await beginsHere(page, "Γράψε κάτι που δεν θέλω");
    await card(page).getByRole("button", { name: "Do not allow" }).click();
    await expect(state(page, /^(?:Done|Failed)/)).toBeVisible();
    expect(existsSync(stage.shop.inProject("όχι.txt"))).toBe(false);
  });
});

test.describe("several things that the model wants in one answer", () => {
  const wants = (...commands: string[]) => [
    calls(...commands.flatMap((command, at) => [call(`c${at + 1}`, "bash"), args({ command })])),
    says(text("Έγινε.")),
  ];
  const isThere = (...names: string[]) =>
    names.map((name) => existsSync(stage.shop.inProject(name)));

  test("are one question with each of them whole, and one yes", async ({ page }) => {
    await stage.shop.modelSays(wants("touch p1.txt", "touch p2.txt", "touch 'p 3.txt'"));
    const run = await beginsHere(page, "Κάνε τρία αρχεία");
    await expect(card(page)).toHaveCount(1);
    await expect(card(page)).toContainText("The run wants to run these 3 commands once each");
    await expect(card(page).getByRole("region", { name: /^Command [123] of 3$/ })).toHaveText([
      "touch p1.txt",
      "touch p2.txt",
      "touch 'p 3.txt'",
    ]);
    await expect(card(page)).toContainText("The yes is for exactly these 3, once each");
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, "grouped-question");
    expect(isThere("p1.txt", "p2.txt", "p 3.txt")).toEqual([false, false, false]);
    await card(page).getByRole("button", { name: "Allow these 3 once" }).click();
    await expect(state(page, /^Done/)).toBeVisible();
    expect(isThere("p1.txt", "p2.txt", "p 3.txt")).toEqual([true, true, true]);
    const [there] = await receipts(page, run);
    expect((there as { approvals: string[] }).approvals).toHaveLength(3);
  });

  test("are refused together by one no", async ({ page }) => {
    await stage.shop.modelSays(wants("touch n1.txt", "touch n2.txt"));
    await beginsHere(page, "Κάνε δύο αρχεία που δεν θέλω");
    await card(page).getByRole("button", { name: "Allow none of them" }).click();
    await expect(state(page, /^(?:Done|Failed|Not done)/)).toBeVisible();
    expect(isThere("n1.txt", "n2.txt")).toEqual([false, false]);
  });

  test("leave the rest to the page when a terminal answers one of them", async ({ page }) => {
    await stage.shop.modelSays(wants("touch t1.txt", "touch t2.txt"));
    await beginsHere(page, "Κάνε δύο αρχεία από δύο μέρη");
    await expect(card(page).getByRole("region", { name: /^Command/ })).toHaveCount(2);
    const said = await stage.shop.cli(["approve", await stage.shop.questionCode(), "--yes"]);
    expect(said.exit, said.screen).toBe(0);
    await expect(card(page).getByRole("region", { name: /^Command/ })).toHaveCount(1);
    // The run waits until both have an answer.
    expect(isThere("t1.txt", "t2.txt")).toEqual([false, false]);
    await allow(page).click();
    await expect(state(page, /^Done/)).toBeVisible();
    expect(isThere("t1.txt", "t2.txt")).toEqual([true, true]);
  });
});

test.describe("one run, from both sides", () => {
  test("begins in the terminal, is approved on the page, and has one receipt", async ({ page }) => {
    const run = await asks("μήλο");
    await opens(page, run);
    await expect(card(page)).toContainText("echo μήλο >> a.txt");
    await expect(card(page)).toContainText("every file of the project");
    await expect(card(page)).toContainText("The check has not run yet");
    await expect(card(page)).toContainText(/left\)/);
    expect(file()).not.toContain("μήλο");
    await allow(page).click();
    await expect(focus(page)).toHaveText("Allowed once.");
    await expect(state(page, DONE)).toBeVisible();
    expect(file()).toContain("μήλο");

    await page.getByRole("tab", { name: "Changes" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("added: μήλο");
    await page.getByRole("tab", { name: "Checks" }).click();
    await page
      .getByRole("tabpanel")
      .getByRole("button", { name: /^What it said/ })
      .click();
    await expect(page.getByRole("region", { name: /^What it said/ })).toHaveText("μήλο\n");
    const [there, here] = await receipts(page, run);
    expect(there).toMatchObject({ terminal_state: "succeeded", checks: [{ outcome: "passed" }] });
    expect(here).toEqual(there);
  });

  test("begins in the terminal, its patch is read and approved on the page, its check runs, and both show one receipt", async ({
    page,
  }) => {
    writeFileSync(stage.shop.inProject("c.txt"), "ένα\nδύο\nτρία\n");
    const edits = [{ old: "δύο", text: "σύκο" }];
    await stage.shop.modelSays([
      calls(call("p1", "edit"), args({ path: "c.txt", edits })),
      says(text("Άλλαξα μία γραμμή.")),
    ]);
    const run = await stage.begins("Άλλαξε τη δεύτερη γραμμή", "--check", "grep σύκο c.txt");
    await stage.shop.questionCode();
    await opens(page, run);
    const lines = card(page).getByRole("region", { name: "Lines of c.txt" });
    await expect(lines).toContainText("- removed δύο");
    await expect(lines).toContainText("+ added σύκο");
    await expect(card(page)).toContainText("The check has not run yet");
    expect(readFileSync(stage.shop.inProject("c.txt"), "utf8")).not.toContain("σύκο");
    await allow(page).click();
    await expect(focus(page)).toHaveText("Allowed once.");
    await expect(state(page, DONE)).toBeVisible();
    expect(readFileSync(stage.shop.inProject("c.txt"), "utf8")).toBe("ένα\nσύκο\nτρία\n");
    const [there, here] = await receipts(page, run);
    expect(there).toMatchObject({ terminal_state: "succeeded", checks: [{ outcome: "passed" }] });
    expect(here).toEqual(there);
  });

  test("begins on the page, is approved in the terminal, and has one receipt", async ({ page }) => {
    await stage.shop.modelSays(adds("κεράσι"));
    await signIn(page, origin(), await web.anotherCode());
    await expect(page.getByRole("heading", { level: 1, name: "έργο 1" })).toBeVisible();
    await expect(page.getByRole("main").getByText("branch main")).toBeVisible();
    await page.getByRole("button", { name: "Begin" }).click();
    await expect(page.getByRole("textbox", { name: "Task" })).toBeFocused();
    await expect(page.getByText("Write the task first.")).toBeVisible();
    await page.getByRole("textbox", { name: "Task" }).fill("Πρόσθεσε τη λέξη κεράσι");
    await page.getByRole("button", { name: "Begin" }).click();
    await expect(page).toHaveURL(/\/runs\/run-/);
    await expect(card(page)).toContainText("echo κεράσι >> a.txt");
    const run = page.url().split("/").at(-1) ?? "";

    const said = await stage.shop.cli(["approve", await stage.shop.questionCode(), "--yes"]);
    expect(said.exit).toBe(0);
    await expect(page.getByText("Already answered in the terminal: allowed.")).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(state(page, /^(?:Done|Failed)/)).toBeVisible();
    expect(file()).toContain("κεράσι");
    const [there, here] = await receipts(page, run);
    expect(here).toEqual(there);
    // The page has begun it, and the terminal follows it like any other run.
    expect((await stage.shop.cli(["watch", run])).screen).toContain("Πρόσθεσα: κεράσι.");
  });

  test("takes a no: nothing is written, and the run is told so", async ({ page }) => {
    const run = await asks("ξύδι");
    await opens(page, run);
    await card(page).getByRole("button", { name: "Do not allow" }).click();
    await expect(focus(page)).toHaveText(/^Not allowed\. The run is told so/);
    await expect(state(page, "Failed")).toBeVisible();
    await expect(page.getByText("not begun (ERR_APPROVAL_DENIED)")).toBeVisible();
    expect(file()).not.toContain("ξύδι");
    const [there, here] = await receipts(page, run);
    expect(there).toMatchObject({ terminal_state: "failed", checks: [{ outcome: "failed" }] });
    expect(here).toEqual(there);
  });

  test("shows what a file and a command say as text, and their names too", async ({ page }) => {
    const evil = `<img src=x onerror="window.hacked=1"><script>window.hacked=2</script>`;
    const color = "\u001b[31mκόκκινο\u001b[0m\u001b]0;title\u0007 \u202eτέλος";
    writeFileSync(stage.shop.inProject("κακό.html"), `${evil}\n${color}\n`);
    writeFileSync(stage.shop.inProject("<b onclick=x>.txt"), "όνομα\n");
    await stage.shop.modelSays([bash("cat κακό.html", "c1"), says(text(`Διάβασα: ${evil}`))]);
    const run = await stage.begins("Διάβασε το κακό.html", "--check", "cat κακό.html");
    await opens(page, run);
    await expect(state(page, DONE)).toBeVisible();
    await page.getByRole("button", { name: /^Output/ }).click();
    const output = page.getByRole("region", { name: /^Output/ });
    await expect(output).toContainText(evil);
    await expect(output).toContainText("κόκκινο τέλος");
    const changes = page.getByRole("tabpanel");
    await expect(changes).toContainText("<b onclick=x>.txt");
    await expect(changes).toContainText(evil);
    // In a change nothing is left out, because somebody decides by it.
    await expect(changes).toContainText("⟨U+001B⟩[31mκόκκινο");
    await page.getByRole("tab", { name: "Checks" }).click();
    await page
      .getByRole("tabpanel")
      .getByRole("button", { name: /^What it said/ })
      .click();
    await expect(page.getByRole("region", { name: /^What it said/ })).toContainText(evil);
    expect(await page.locator("main").locator("img, script, b, iframe").count()).toBe(0);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    for (const name of ["κακό.html", "<b onclick=x>.txt"]) rmSync(stage.shop.inProject(name));
  });

  test("says in the language of the page what the harness wrote about a check, and leaves what a program said", async ({
    page,
    context,
  }) => {
    await stage.shop.modelSays(Array.from({ length: 8 }, () => says(text("Έτοιμο."))));
    const run = await stage.begins("Μέτρησε", "--check", "true", "--check", "cat missing.txt");
    await prefers(context, { language: "el" });
    await opens(page, run);
    const tab = page.getByRole("tab", { name: /^Έλεγχοι/ });
    const checks = page.getByRole("tabpanel", { name: /^Έλεγχοι/ });
    await tab.click();
    await expect(checks.getByText("Περνάει ο έλεγχος που όρισες")).toHaveCount(2);
    await expect(checks.getByText(/^κωδικός εξόδου 0, μετά από [\d,]+ δ\.$/)).toBeVisible();
    const failed = /^κωδικός εξόδου 1, μετά από [\d,]+ δ\.: .*missing\.txt: No such file/;
    await expect(checks.getByText(failed)).toBeVisible();
    const activity = page.getByRole("region", { name: "Δραστηριότητα" });
    await expect(activity.getByText(failed).first()).toBeVisible();
  });

  test("shows files that are no text, have a line break in their name or never break a line", async ({
    page,
  }) => {
    const files = {
      "εικόνα.bin": Buffer.from([0, 1, 2, 255, 254, 0, 27, 91, 51, 49, 109]),
      "δύο\nγραμμές.txt": "κάτι\n",
      "μακρύ.txt": `${"λ".repeat(300_000)}\n`,
    };
    for (const [name, content] of Object.entries(files))
      writeFileSync(stage.shop.inProject(name), content);
    await stage.shop.modelSays([says(text("Κοίταξα."))]);
    const run = await stage.begins("Κοίτα τα αρχεία", "--check", "true");
    await opens(page, run);
    await expect(state(page, DONE)).toBeVisible();
    await page.getByRole("tab", { name: "Changes" }).click();
    const changes = page.getByRole("tabpanel");
    for (const name of ["εικόνα.bin", "μακρύ.txt"]) await expect(changes).toContainText(name);
    // A line break in a name would let one file look like two.
    await expect(changes).toContainText("δύο⟨U+000A⟩γραμμές.txt");
    await expect(changes).toContainText("it is no text");
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, "odd-files", true);
    for (const name of Object.keys(files)) rmSync(stage.shop.inProject(name));
  });

  test("names the folder in which the command really runs, before anything is opened", async ({
    page,
  }) => {
    mkdirSync(stage.shop.inProject("src"));
    writeFileSync(stage.shop.inProject("src/keep.txt"), "x\n");
    const command = { command: "rm -f *.txt", folder: "src" };
    await stage.shop.modelSays([calls(call("c1", "bash"), args(command)), says(text("Έτοιμο."))]);
    const run = await stage.begins("Καθάρισε", "--check", "true");
    await stage.shop.questionCode();
    const folder = realpathSync(stage.shop.inProject("src"));
    await signIn(page, origin(), await web.anotherCode());
    await expect(page.getByRole("listitem").filter({ hasText: "rm -f" })).toContainText(folder);
    await page.getByRole("link", { name: "Look at it" }).click();
    await expect(card(page).getByRole("definition").filter({ hasText: folder })).toBeVisible();
    // The terminal says the same about the same question.
    const said = await stage.shop.cli(["review", run]);
    expect(said.screen.replace(/\s+/g, "")).toContain(folder.replace(/\s+/g, ""));
    await allow(page).click();
    await expect(state(page, DONE)).toBeVisible();
    // And there it ran.
    expect(existsSync(stage.shop.inProject("src/keep.txt"))).toBe(false);
    expect(existsSync(stage.shop.inProject("a.txt"))).toBe(true);
    rmSync(stage.shop.inProject("src"), { recursive: true });
  });

  test("takes one answer when two browsers answer at once", async ({ page, browser }) => {
    const run = await asks("σύκο");
    await opens(page, run);
    const other = await another(browser, run);
    await Promise.all([expect(card(page)).toBeVisible(), expect(card(other)).toBeVisible()]);
    // Neither answer reaches the server before both are on their way.
    let sent = 0;
    for (const one of [page, other])
      await one.route("**/approve", async (route) => {
        sent += 1;
        await expect.poll(() => sent).toBe(2);
        await route.continue();
      });
    for (const one of [page, other]) await expect(allow(one)).toBeEnabled();
    await Promise.all([page, other].map((one) => allow(one).dispatchEvent("click")));
    const mine = "Allowed once.";
    const theirs = "Already answered in the browser: allowed.";
    const texts = await Promise.all(
      [page, other].map((one) =>
        one.getByText(new RegExp(`^(?:${mine}|${theirs})$`)).textContent(),
      ),
    );
    expect(texts.sort()).toEqual([mine, theirs].sort());
    for (const one of [page, other]) await expect(state(one, DONE)).toBeVisible();
    expect(file().split("σύκο")).toHaveLength(2);
    await other.context().close();
  });

  test("sends one answer for two clicks, and says at once that it is on its way", async ({
    page,
  }) => {
    const run = await asks("ρόδι");
    await opens(page, run);
    await expect(allow(page)).toBeEnabled();
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST")
        sent.push(new URL(request.url()).pathname.split("/").at(-1) ?? "");
    });
    // The server answers late, so that everything before its answer can be seen.
    await page.route("**/approve", async (route) => {
      await new Promise((done) => setTimeout(done, 600));
      await route.continue();
    });
    const ms = await page.evaluate(async () => {
      const button = [...document.querySelectorAll("article button")].find((one) =>
        /Allow once/.test(one.textContent ?? ""),
      ) as HTMLButtonElement;
      const start = performance.now();
      button.click();
      button.click();
      while (!/Allowing/.test(button.textContent ?? "")) await new Promise(requestAnimationFrame);
      button.click();
      return performance.now() - start;
    });
    // Plan §7.8: what a person does on the page is acknowledged within 200 ms.
    expect(ms).toBeLessThan(200);
    await expect(card(page).getByRole("button", { name: "Do not allow" })).toBeDisabled();
    await expect(page.getByText(/^Allowed once/)).toHaveCount(0);
    await expect(page.getByText(/^Allowed once/)).toBeVisible();
    expect(sent).toEqual(["approve"]);
    await expect(state(page, DONE)).toBeVisible();
  });

  test("goes from the code to the receipt with the keyboard alone", async ({ page }) => {
    writeFileSync(stage.shop.inProject("σημείωση.md"), "Κάτι που υπάρχει ήδη.\n");
    const run = await asks("λεμόνι");
    const press = async (...keys: string[]) => {
      for (const key of keys) await page.keyboard.press(key);
    };
    /** Goes on with the tabulator until something is reached, and sees that the focus is always shown. */
    const reach = async (name: RegExp) => {
      for (let steps = 0; steps < 40; steps += 1) {
        await press("Tab");
        const found = await page.evaluate(() => {
          const at = document.activeElement as HTMLElement;
          const { outlineStyle, outlineWidth } = getComputedStyle(at);
          const { top, bottom } = at.getBoundingClientRect();
          return {
            text: (at.textContent ?? "").trim().slice(0, 80),
            tag: at.tagName,
            isShown: outlineStyle !== "none" && outlineWidth !== "0px",
            isInView: bottom > 0 && top < innerHeight,
          };
        });
        expect(found).toEqual({ ...found, isShown: true, isInView: true });
        if (name.test(found.text)) return;
      }
      throw new Error(`${name} cannot be reached`);
    };
    await page.goto(origin());
    await expect(page.getByRole("textbox")).toBeFocused();
    await page.keyboard.type(await web.anotherCode());
    await press("Enter");
    await expect(page.getByRole("heading", { name: "What should be done?" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Look at it" })).toBeVisible();
    await reach(/^Look at it$/);
    await press("Enter");
    await expect(page).toHaveURL(new RegExp(run));
    await expect(card(page).getByRole("button", { name: "See the changes" })).toBeVisible();
    await reach(/waits for your answer$/);
    await press("Enter");
    await reach(/^echo λεμόνι >> a\.txt$/);
    await reach(/^See the changes$/);
    await press("Enter");
    await expect(page.getByRole("tab", { name: "Changes" })).toBeFocused();
    await page.getByRole("heading", { name: /waits for your answer$/ }).focus();
    await reach(/^Everything that the yes covers/);
    await press("Enter");
    await expect(
      page.getByRole("region", { name: "Everything that the yes covers" }),
    ).toContainText("payload_sha256");
    await isAccessible(page);
    await reach(/^Allow once$/);
    await expect(focus(page)).toBeEnabled();
    await press("Space");
    await expect(focus(page)).toHaveText(/^Allowed once/);
    await expect(state(page, DONE)).toBeVisible();
    await reach(/^Changes/);
    await press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Checks" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await reach(/^What it said/);
    await press("Enter");
    await expect(page.getByRole("region", { name: /^What it said/ })).toContainText("λεμόνι");
  });

  test("is stopped only after a second question, and the focus comes back", async ({ page }) => {
    const run = await asks("πιπέρι");
    await opens(page, run);
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await stop.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Stop this run?" });
    await expect(dialog).toBeVisible();
    await isAccessible(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(stop).toBeFocused();
    await stop.click();
    await dialog.getByRole("button", { name: "Stop the run" }).click();
    await expect(state(page, /^Stopped/)).toContainText("a person has stopped it");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(card(page)).toHaveCount(0);
    await expect(stop).toHaveCount(0);
    expect(file()).not.toContain("πιπέρι");
    expect((await stage.shop.cli(["review", run])).screen).toContain("cancelled");
  });
});
