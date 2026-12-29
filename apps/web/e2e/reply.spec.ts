/**
 * An answer to one answer of before, in the Studio with the real program: the button beside the words of the model, what stands
 * above the message field until it is sent, and what the model gets.
 */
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

const FIRST = "Το έκανα με δύο βήματα, και δες το @secrets.txt για το τρίτο.";
const SLOWLY = { timeout: 30_000 };

test.describe("an answer to one answer", () => {
  let stage: Stage;
  let web: Web;
  let run = "";
  let server: Awaited<ReturnType<Stage["shop"]["scene"]>>;
  test.beforeEach(async () => {
    stage = await Stage.open();
    server = await stage.shop.scene([says(text(FIRST)), says(text("Γιατί ήταν πιο σίγουρο."))]);
    web = await stage.web();
    const said = await stage.shop.cli(["run", "Φτιάξε το", "--mode", "plan", "--json"]);
    run = (said.json() as { run_id: string }).run_id;
  });
  test.afterEach(() => stage.close());

  const open = async (page: Page) =>
    signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());

  test("is written with the keyboard alone, and the model gets which one is meant", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await page.setViewportSize({ width: 320, height: 800 });
    await open(page);
    const button = page.getByRole("button", { name: "Απάντησε σε αυτό" });
    await expect(button).toHaveCount(1);
    await tabTo(page, button);
    await page.keyboard.press("Enter");
    // The words are the ones of the model, and the field says that they belong to it.
    const field = page.getByRole("textbox", { name: "Συνέχισε σε αυτή τη συνεδρία" });
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleDescription(
      /Το μήνυμά σου αφορά αυτή την απάντηση: .*Το έκανα με δύο βήματα/,
    );
    await picture(page, "reply-320-el");
    await isAccessible(page);
    await fitsIn(page);
    await page.keyboard.type("Γιατί έτσι;");
    await page.keyboard.press("Control+Enter");
    await expect(page.getByText("Γιατί ήταν πιο σίγουρο.")).toBeVisible(SLOWLY);
    const asked = server.player.requests.at(-1)?.request.messages ?? [];
    const words = asked.findLast(({ role, text }) => role === "user" && text.startsWith("Γιατί"));
    expect(words?.text).toBe(`Γιατί έτσι;\n\n[About your earlier words: “${FIRST}”]`);
    // The next message is about nothing any more.
    await expect(page.getByText("Το μήνυμά σου αφορά αυτή την απάντηση:")).toHaveCount(0);
  });

  test("is taken away again, and the words that were typed stay", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const field = page.getByRole("textbox", { name: "Go on in this session" });
    await field.fill("Why?");
    await page.getByRole("button", { name: "Answer this" }).click();
    await expect(page.getByText("Your message is about this answer:")).toBeVisible();
    await picture(page, "reply-wide-en");
    await isAccessible(page);
    await page.getByRole("button", { name: "Not about this" }).click();
    await expect(page.getByText("Your message is about this answer:")).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Why?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Γιατί ήταν πιο σίγουρο.")).toBeVisible(SLOWLY);
    const asked = server.player.requests.at(-1)?.request.messages ?? [];
    expect(asked.some(({ text }) => text.includes("About your earlier words"))).toBe(false);
  });
});
