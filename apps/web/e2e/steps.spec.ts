/**
 * The list of steps that a model keeps of its task, on the page of the run (plan §7.2, H13). The kernel, the command and the run are real. stands in:
 * the replay server, for a real model, which would cost money.
 */
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

test.describe("the steps of a task", () => {
  let stage: Stage;
  let web: Web;
  test.beforeAll(async () => {
    const shop = await Workshop.open();
    stage = Stage.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["flags", "set", "tools.steps", "on"])).exit).toBe(0);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("stand beside the run with their state, and can be closed", async ({ page }) => {
    const steps = [
      { text: "Διάβασε τον κώδικα", state: "done" },
      { text: "Γράψε τη δοκιμή", state: "now" },
      { text: "Τρέξε τα όλα", state: "open" },
      { text: "Γράψε και οδηγό", state: "dropped" },
    ];
    await stage.shop.modelSays([
      calls(call("s1", "steps"), args({ steps })),
      says(text("Εντάξει.")),
    ]);
    const run = await stage.begins("Μεγάλη δουλειά", "--mode", "plan");
    await signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());
    const list = page.getByRole("region", { name: /Steps of the task/ });
    await expect(list.getByText("1 of 4 done")).toBeVisible();
    for (const [words, state] of [
      ["Διάβασε τον κώδικα", "done"],
      ["Γράψε τη δοκιμή", "works on it"],
      ["Τρέξε τα όλα", "open"],
      ["Γράψε και οδηγό", "left out"],
    ] as const)
      await expect(list.getByRole("listitem").filter({ hasText: words })).toContainText(state);
    await isAccessible(page);
    await picture(page, "steps-wide-dark-en");
    await page.setViewportSize({ width: 360, height: 780 });
    // A narrow window shows one part at a time, as soon as the page has heard of its size.
    await expect(page.getByRole("tab")).toHaveCount(4);
    await fitsIn(page);
    await list.getByText("1 of 4 done").click();
    await expect(list.getByText("Τρέξε τα όλα")).toBeHidden();
  });
});
