/**
 * Who works for a run, on its page (plan §8.3, H13): its helper with what it does now, what it has cost and the way to its own page. The kernel, the
 * command and the runs are real. stands in: the replay server, for a real model, which would cost money and could not be held at one word.
 */
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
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

const QUESTION = "Τι γράφει το a.txt;";

test.describe("the agents of a run", () => {
  let stage: Stage;
  let web: Web;
  test.beforeAll(async () => {
    const shop = await Workshop.open();
    stage = Stage.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("stand beside it with what each does now, and lead to its own page by the keyboard", async ({
    page,
    context,
  }) => {
    const gate = Promise.withResolvers<void>();
    await stage.shop.modelSays(
      [
        calls(call("h1", "helper"), args({ question: QUESTION })),
        calls(call("r1", "read"), args({ path: "a.txt" })),
        says(text("Γράφει\n"), text("«ένα».", 1)),
        says(text("Εντάξει.")),
      ],
      { sleep: () => gate.promise },
    );
    const run = await stage.begins("Ρώτα κάποιον", "--mode", "plan");
    const address = `${new URL(web.url).origin}/runs/${run}`;
    await signIn(page, address, await web.anotherCode());
    const list = page.getByRole("region", { name: /Agents of this run/ });
    const [first] = [list.getByRole("listitem").first()];
    await expect(first).toContainText(`Helper 1: ${QUESTION}`);
    await expect(first).toContainText("Writes");
    await expect(first).toContainText("no price");
    await expect(list.getByText("1 of 1 at work")).toBeVisible();
    await isAccessible(page);
    await picture(page, "agents-wide-dark-en");

    // On the narrowest screen, in the other language.
    await prefers(context, { language: "el", theme: "light" });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(address);
    const greek = page.getByRole("region", { name: /Βοηθοί αυτής της εργασίας/ });
    await expect(greek.getByRole("listitem").first()).toContainText(`Βοηθός 1: ${QUESTION}`);
    await expect(greek.getByRole("listitem").first()).toContainText("Γράφει");
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, "agents-narrow-light-el");

    gate.resolve();
    await expect(greek.getByText("1, κανένας δεν δουλεύει")).toBeVisible({ timeout: 20_000 });
    const way = greek.getByRole("link", { name: /Βοηθός 1/ });
    await tabTo(page, way);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/runs\/(?!undefined)/);
    expect(new URL(page.url()).pathname).not.toBe(`/runs/${run}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("asks you one question");
    // Nobody works for the helper, so its page has no such list.
    await expect(page.getByRole("region", { name: /Βοηθοί αυτής της εργασίας/ })).toHaveCount(0);
  });

  test("are not there when a run has worked alone", async ({ page }) => {
    await stage.shop.modelSays([says(text("Μόνος μου."))]);
    const run = await stage.begins("Κάνε το μόνος", "--mode", "plan");
    const address = `${new URL(web.url).origin}/runs/${run}`;
    const asked = page.waitForResponse((one) => one.url().endsWith(`/runs/${run}/agents`));
    await signIn(page, address, await web.anotherCode());
    expect((await asked).status()).toBe(200);
    await expect(page.getByText("Μόνος μου.")).toBeVisible();
    await expect(page.getByRole("region", { name: /Agents of this run/ })).toHaveCount(0);
  });
});
