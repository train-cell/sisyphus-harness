/** Which press is a yes (plan H13): one that was made after the person could read the question, and never one that was meant for the one before. */
import type { Question } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, picture, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let lab: Lab;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  lab = Lab.in(stage.shop.at);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const card = (page: Page) => page.getByRole("article");
const allow = (page: Page, command: string) =>
  card(page).filter({ hasText: command }).getByRole("button", { name: "Allow once" });
const EARLY = "That press came too early and did not count.";

/** A run whose first question is answered already, so that every next one stands in the same place. */
async function opens(page: Page, run: string) {
  const worker = await lab.run(run);
  await lab.question(run, "git push origin zero");
  await signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());
  await allow(page, "git push origin zero").click();
  await expect(page.getByText("Allowed once.")).toBeVisible();
  return (command: string) => asks(worker, run, command);
}
/** A question as a run at work asks it: the record says so, and the page looks. */
async function asks(worker: Worker, run: string, command: string): Promise<Question> {
  const question = await lab.question(run, command);
  const { approval_id, summary } = question;
  await worker.event({ event_type: "approval_needed", payload: { approval_id, summary } });
  return question;
}
/** What the kernel has kept as allowed. */
async function allowed(run: string): Promise<string[]> {
  const { approvals } = await stage.shop.at.owner.call("run.review", { run_id: run });
  return approvals.answers
    .filter(({ status }) => status === "approved")
    .map(({ summary }) => summary.replace(/^.*shell: /, ""));
}
/** Puts the focus on a button in the frame in which it comes, and says which buttons of its question work then. */
const meets = (page: Page, command: string, name: string) =>
  page.evaluate(
    async ([command, name]) => {
      for (;;) {
        const article = [...document.querySelectorAll("article")].find((one) =>
          one.textContent?.includes(command),
        );
        const buttons = [...(article?.querySelectorAll("button") ?? [])];
        const works = (word: string) =>
          buttons.find(({ textContent }) => textContent === word)?.ariaDisabled !== "true";
        const found = buttons.find(({ textContent }) => textContent === name);
        if (found !== undefined) {
          found.focus();
          return { yes: works("Allow once"), no: works("Do not allow") };
        }
        await new Promise(requestAnimationFrame);
      }
    },
    [command, name] as const,
  );
const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

test.describe("a yes", () => {
  test("is not given by a hand that goes on pressing where the next question has come", async ({
    page,
  }) => {
    const ask = await opens(page, "run-hand");
    await ask("git push origin one");
    await ask("git push origin two");
    await expect(card(page)).toHaveCount(2);
    await expect(allow(page, "git push origin one")).toBeEnabled();
    // A hand presses only what it sees. How far the page went back up when the question before it left depends on the moment.
    await allow(page, "git push origin one").scrollIntoViewIfNeeded();
    const box = await allow(page, "git push origin one").boundingBox();
    if (box === null) throw new Error("the button is not there");
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(x, y);
    await expect(card(page)).toHaveCount(1);
    for (let at = 0; at < 15; at += 1) {
      await page.mouse.click(x, y);
      await pause(page, 100);
    }
    // The same place is the yes of the other question now.
    const there = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent,
      [x, y] as const,
    );
    expect(there).toBe("Allow once");
    await expect(card(page).getByRole("status")).toContainText(EARLY);
    expect(await allowed("run-hand")).toEqual(["git push origin zero", "git push origin one"]);
    await isAccessible(page);
    await picture(page, "press-too-early");
    await expect(allow(page, "git push origin two")).toBeEnabled();
    await page.mouse.click(x, y);
    await expect(card(page)).toHaveCount(0);
    expect(await allowed("run-hand")).toEqual([
      "git push origin zero",
      "git push origin one",
      "git push origin two",
    ]);
  });

  test("is not given by a button that went down before the question could be read", async ({
    page,
  }) => {
    const ask = await opens(page, "run-down");
    await ask("git push origin one");
    await meets(page, "git push origin one", "Allow once");
    await allow(page, "git push origin one").hover({ force: true });
    await page.mouse.down();
    await expect(allow(page, "git push origin one")).toBeEnabled();
    await page.mouse.up();
    await expect(card(page).getByRole("status")).toContainText(EARLY);
    expect(await allowed("run-down")).toEqual(["git push origin zero"]);
    await allow(page, "git push origin one").click();
    await expect(card(page)).toHaveCount(0);
  });

  for (const key of ["Enter", "Space"])
    test(`is not given by ${key} that is held or pressed again and again`, async ({ page }) => {
      const run = `run-key-${key}`;
      const ask = await opens(page, run);
      await ask("git push origin one");
      await meets(page, "git push origin one", "Allow once");
      // Held: the keyboard says again and again that the key is down.
      for (let at = 0; at < 30; at += 1) {
        await page.keyboard.down(key);
        await pause(page, 50);
      }
      await page.keyboard.up(key);
      await pause(page, 200);
      expect(await allowed(run)).toEqual(["git push origin zero"]);
      await ask("git push origin two");
      await meets(page, "git push origin two", "Allow once");
      for (let at = 0; at < 15; at += 1) {
        await page.keyboard.press(key);
        await pause(page, 100);
      }
      await expect(card(page).last().getByRole("status")).toContainText(EARLY);
      expect(await allowed(run)).toEqual(["git push origin zero"]);
      // One new press is a yes.
      await expect(allow(page, "git push origin two")).toBeEnabled();
      await page.keyboard.press(key);
      await expect(card(page)).toHaveCount(1);
      expect(await allowed(run)).toEqual(["git push origin zero", "git push origin two"]);
    });

  test("waits also when the terminal has answered the question under the pointer", async ({
    page,
  }) => {
    const ask = await opens(page, "run-terminal");
    const first = await ask("git push origin one");
    await ask("git push origin two");
    await expect(allow(page, "git push origin one")).toBeEnabled();
    await expect(allow(page, "git push origin two")).toBeEnabled();
    expect((await stage.shop.cli(["deny", first.short_code])).exit).toBe(0);
    await page.evaluate(async () => {
      while (document.querySelectorAll("article").length > 1)
        await new Promise(requestAnimationFrame);
    });
    await allow(page, "git push origin two").click({ force: true });
    await expect(card(page).getByRole("status")).toContainText(EARLY);
    expect(await allowed("run-terminal")).toEqual(["git push origin zero"]);
  });

  test("waits for a moment and says so, and the no works at once", async ({ page }) => {
    const ask = await opens(page, "run-no");
    await ask("git push origin one");
    expect(await meets(page, "git push origin one", "Do not allow")).toEqual({
      yes: false,
      no: true,
    });
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^Not allowed/)).toBeVisible();
    await ask("git push origin two");
    await meets(page, "git push origin two", "Allow once");
    await expect(allow(page, "git push origin two")).toHaveAccessibleDescription(
      /The yes works in a moment/,
    );
    await expect(allow(page, "git push origin two")).toBeEnabled();
    await expect(allow(page, "git push origin two")).not.toHaveAccessibleDescription(/in a moment/);
    expect(await allowed("run-no")).toEqual(["git push origin zero"]);
  });
});
