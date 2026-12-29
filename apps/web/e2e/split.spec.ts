/**
 * Several runs side by side (plan §14 "Split workspace", H13): each pane with its project, branch, model, context and writer, the answers and
 * the words that a person gives in it, and one pane at a time in a narrow window. The kernel, the command, the files and the copies of the
 * project are real. stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { bash, needsYes, Workshop, writes } from "../../../packages/cli/test/support/workshop.ts";
import { type replay, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let model: Awaited<ReturnType<typeof replay>>["server"];
let done = "";
let asks = "";
const DONE = "Γράψε «δύο» στο a.txt";
const ASKS = "Look at the clock";
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open();
  stage = Stage.in(shop);
  await shop.scene([bash("printf 'δύο\\n' >> a.txt", "c1"), says(text("Έτοιμο."))]);
  done = await stage.begins(DONE, "--mode", "accept-edits", "--check", "grep δύο a.txt");
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id: done })).state)
    .toBe("succeeded");
  // The second model says how many tokens it has read, and the first one does not.
  const counted = { usage: { dialect: "openai", prompt_tokens: 12_000, completion_tokens: 800 } };
  model = await shop.modelSays([{ ...needsYes(), ...counted }, says(text("I have seen it."))]);
  asks = await stage.begins(ASKS, "--check", "true");
  await shop.questionCode();
  web = await stage.web();
});
test.afterAll(() => stage.close());

const paneOf = (page: Page, name: string | RegExp): Locator => page.getByRole("region", { name });
const fact = (pane: Locator, name: string): Locator =>
  pane.locator("dl > div").filter({ has: pane.page().getByText(name, { exact: true }) });

test.describe
  .serial("runs side by side", () => {
    test("show what each one works on, and are still there after the page is opened again", async ({
      page,
    }) => {
      await signIn(page, `${origin()}/runs/${done}`, await web.anotherCode());
      // From the page of a run it goes to the others.
      await page.getByRole("link", { name: "Show it beside others" }).click();
      await expect(page).toHaveURL(`${origin()}/work/split`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Side by side");
      const left = paneOf(page, DONE);
      await expect(left).toBeVisible();
      await paneOf(page, "What should stand here?").getByRole("button", { name: ASKS }).click();
      const right = paneOf(page, ASKS);
      await expect(right).toBeVisible();

      await expect(fact(left, "Who writes")).toContainText("nobody, it has ended");
      await expect(fact(right, "Who writes")).toContainText("this run");
      for (const pane of [left, right]) {
        await expect(fact(pane, "Project")).toContainText("έργο 1");
        await expect(fact(pane, "Branch")).toContainText("main");
        await expect(fact(pane, "Model")).toContainText("replay-model (on this computer)");
        await expect(fact(pane, "Context")).toContainText(/\d+% of 128k tokens/);
      }
      await expect(left.getByRole("meter", { name: "Context" })).toHaveCount(1);
      await isAccessible(page);
      await picture(page, "split-wide-dark-en");

      // Each one has its own tab, and the other stays as it is.
      await left.getByRole("tab", { name: /^Changes/ }).click();
      await expect(left.getByText("a.txt").first()).toBeVisible();
      await expect(right.getByRole("tab", { name: "Activity" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.reload();
      await expect(paneOf(page, DONE)).toBeVisible();
      await expect(paneOf(page, ASKS)).toBeVisible();
      await expect(page.getByRole("region", { name: "What should stand here?" })).toHaveCount(0);
    });

    test("are four at most: then there is no button for more, and one more run takes no place", async ({
      page,
    }) => {
      await signIn(page, `${origin()}/work/split#run=${done}`, await web.anotherCode());
      await expect(paneOf(page, DONE)).toBeVisible();
      const more = page.getByRole("button", { name: "Add a pane" });
      const empty = page.getByRole("region", { name: "What should stand here?" });
      // The first empty one stands there already, or is asked for.
      while ((await more.count()) > 0) await more.click();
      await expect(page.getByText("Four panes are the most.")).toBeVisible();
      await expect(empty).toHaveCount(3);
      await empty.first().getByRole("button", { name: ASKS }).click();
      await expect(empty).toHaveCount(2);
      for (const pane of [DONE, ASKS])
        await expect(paneOf(page, pane).getByRole("meter", { name: "Context" })).toHaveCount(1);
      await page.reload();
      await expect(paneOf(page, ASKS)).toBeVisible();
      await expect(empty).toHaveCount(2);
      await expect(more).toHaveCount(0);
    });

    test("let the person speak to the one that works, and answer it", async ({ page }) => {
      await signIn(page, `${origin()}/work/split#run=${asks}`, await web.anotherCode());
      const pane = paneOf(page, ASKS);
      const field = pane.getByRole("textbox", { name: "Tell the run something" });
      await pane.getByRole("button", { name: "Send" }).click();
      await expect(pane.getByText("Write something first.")).toBeVisible();
      await expect(field).toBeFocused();
      await field.fill("Πες το στα ελληνικά.");
      await field.press("ControlOrMeta+Enter");
      await expect(pane.getByText(/^Sent\. The run reads it/)).toBeVisible();
      await expect(field).toHaveValue("");
      await pane
        .getByRole("button", { name: /^Allow/ })
        .first()
        .click();
      await expect(pane.getByText("I have seen it.")).toBeVisible();
      await expect(fact(pane, "Who writes")).toContainText("nobody, it has ended");
      // The words have reached the model, and not only the page.
      const read = model.player.requests.map(({ request }) => JSON.stringify(request));
      expect(read.filter((one) => one.includes("Πες το στα ελληνικά."))).toHaveLength(1);

      // The run has ended, so the next words begin another one in the same session, in the same place.
      await stage.shop.modelSays([says(text("Ναι, το θυμάμαι."))]);
      await pane.getByRole("textbox", { name: "Go on in this session" }).fill("Θυμάσαι τι είδες;");
      await pane.getByRole("button", { name: "Send" }).click();
      const next = paneOf(page, "Θυμάσαι τι είδες;");
      await expect(next.getByText("Ναι, το θυμάμαι.")).toBeVisible();
      await expect(paneOf(page, ASKS)).toHaveCount(0);
    });

    test("take a yes only for the run that stands in the pane, each with a moment of its own", async ({
      page,
    }) => {
      const { shop } = stage;
      const adds = (word: string, id: string) => bash(`echo ${word} >> ${word[0]}.txt`, id);
      const runs: string[] = [];
      for (const turns of [
        [adds("left", "c1")],
        [adds("right", "c1"), adds("rest", "c2"), says(text("Τέλος.")), says(text("Τέλος."))],
      ]) {
        await shop.modelSays(turns);
        runs.push(await stage.begins(`Γράψε ${runs.length + 1}`, "--check", "true"));
        await expect
          .poll(async () => {
            const { questions } = await shop.at.owner.call("trust.approval_list", {});
            return questions.some(({ approval }) => approval.run_id === runs.at(-1));
          })
          .toBe(true);
      }
      await signIn(page, `${origin()}/work/split#run=${runs[0]}`, await web.anotherCode());
      const [left, right] = [paneOf(page, "Γράψε 1"), paneOf(page, "Γράψε 2")];
      const yes = (pane: Locator) => pane.getByRole("button", { name: "Allow once" });
      await expect(yes(left)).toBeEnabled();
      await page.goto(`${origin()}/work/split#run=${runs[1]}`);
      await yes(right).click();
      // The next question of the one waits for a moment, and the question of the other does not.
      await expect(right.getByRole("article")).toContainText("echo rest >> r.txt");
      await expect(yes(right)).toHaveAttribute("aria-disabled", "true");
      await expect(yes(left)).toHaveAttribute("aria-disabled", "false");
      expect(existsSync(shop.inProject("l.txt"))).toBe(false);
      await yes(left).click();
      await expect(left.getByText("Τέλος.")).toBeVisible();
      await expect(right.getByRole("article")).toContainText("echo rest >> r.txt");
      const read = (name: string) => readFileSync(shop.inProject(name), "utf8");
      expect([read("l.txt"), read("r.txt")]).toEqual(["left\n", "right\n"]);
      await yes(right).click();
      await expect(right.getByText("Τέλος.")).toBeVisible();
      expect(read("r.txt")).toBe("right\nrest\n");
    });

    test("begin another one in a copy of its own beside one that writes", async ({ page }) => {
      await stage.shop.modelSays([
        needsYes(),
        writes("b.txt", "τρία\n", "c2"),
        says(text("Έτοιμο.")),
      ]);
      const first = await stage.begins("Κοίτα πάλι την ώρα", "--check", "true");
      await stage.shop.questionCode();
      await signIn(page, `${origin()}/work/split#run=${first}`, await web.anotherCode());
      await expect(paneOf(page, "Κοίτα πάλι την ώρα")).toBeVisible();
      await page.getByRole("button", { name: "Add a pane" }).click();
      // The new one is the last one, and the person goes on there.
      await expect(paneOf(page, "What should stand here?")).toHaveCount(2);
      const empty = paneOf(page, "What should stand here?").last();
      await expect(empty.getByRole("heading", { level: 2 })).toBeFocused();
      // What stands beside it already is not offered once more.
      await expect(empty.getByRole("button", { name: "Κοίτα πάλι την ώρα" })).toHaveCount(0);
      await expect(empty.getByRole("radio", { name: /^Separate copy/ })).toBeChecked();
      await empty.getByRole("textbox", { name: "Task" }).fill("Γράψε το b.txt");
      await empty.getByRole("button", { name: "Begin" }).click();
      const second = paneOf(page, "Γράψε το b.txt");
      await expect(fact(second, "Who writes")).toContainText("this run, in a copy of its own");
      await expect(fact(second, "Branch")).not.toContainText(/^Branch\s*main$/);
      const button = page.getByRole("button", { name: /^Close the pane “Γράψε το b\.txt”/ });
      await button.click();
      await expect(second).toHaveCount(0);
      await expect(page.locator("#content")).toBeFocused();
      await stage.shop.cli(["cancel", first]);
    });

    test("are one at a time in a narrow window, in Greek and in light", async ({
      page,
      context,
    }) => {
      await prefers(context, { language: "el", theme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await signIn(page, `${origin()}/work/split#run=${done}`, await web.anotherCode());
      await expect(paneOf(page, DONE)).toBeVisible();
      const tabs = page.getByRole("tablist", { name: "Παράθυρα" }).getByRole("tab");
      await expect(tabs).toHaveCount(2);
      await tabs.nth(1).click();
      await expect(paneOf(page, DONE)).toHaveCount(0);
      await expect(paneOf(page, "Τι να στέκει εδώ;")).toBeVisible();
      await picture(page, "split-narrow-light-el");
      await isAccessible(page);
      for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 844 });
        await fitsIn(page);
      }
    });
  });
