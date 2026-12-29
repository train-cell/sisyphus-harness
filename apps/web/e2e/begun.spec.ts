/**
 * What a person has begun in the Studio and not sent is gone when their session ends, however it ends (plan H13, H15): the next one who signs in,
 * in the same open page, sees nothing of it. The program, the kernel and the browser are real, and the model is played.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const ANSWER = "Το έκανα με δύο βήματα.";
const MINE = "Λόγια που δεν είναι για άλλον";
let stage: Stage;
let web: Web;
let run = "";

test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text(ANSWER))]);
  stage.shop.sees(2_000);
  web = await stage.web();
  const said = await stage.shop.cli(["run", "Φτιάξε το", "--mode", "plan", "--json"]);
  run = (said.json() as { run_id: string }).run_id;
});
test.afterAll(() => stage.close());

const place = () => `${new URL(web.url).origin}/runs/${run}`;
const field = (page: Page) => page.getByRole("textbox", { name: "Go on in this session" });
const comes = async (page: Page, code: string): Promise<void> => {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await page.getByRole("textbox").fill(code);
  await page.keyboard.press("Enter");
};

/** The words, the answer that they are about, a comment and a picture. Nothing of it is sent. */
async function begins(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Comment on its lines" }).click();
  const lines = page.getByRole("region", { name: "Text of Answer of the agent" });
  await lines.getByRole("button", { name: "Comment on line 1", exact: true }).click();
  const comment = lines.getByRole("textbox", { name: "What should happen here?" });
  await comment.fill(MINE);
  await comment.press("ControlOrMeta+Enter");
  await expect(waiting(page)).toBeVisible();
  await page.getByRole("button", { name: "Answer this" }).click();
  await field(page).fill(MINE);
  await field(page).evaluate(async (element) => {
    const canvas = new OffscreenCanvas(30, 20);
    canvas.getContext("2d")?.fillRect(0, 0, 30, 20);
    const file = new File([await canvas.convertToBlob()], "a.png", { type: "image/png" });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));
  });
  await expect(pictures(page)).toBeVisible();
  await expect(about(page)).toBeVisible();
}
const waiting = (page: Page) =>
  page.getByRole("region", { name: "1 comment that is not sent yet" });
const pictures = (page: Page) => page.getByRole("list", { name: "Pictures that go along" });
const about = (page: Page) => page.getByText("Your message is about this answer:");

async function isNew(page: Page): Promise<void> {
  await expect(field(page)).toHaveValue("");
  await expect(about(page)).toHaveCount(0);
  await expect(pictures(page)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByText(MINE)).toHaveCount(0);
}

const ENDS: Readonly<Record<string, (page: Page, context: BrowserContext) => Promise<unknown>>> = {
  "the person signs out": (page) => page.getByRole("button", { name: "Sign out" }).click(),
  "the server does not know the session any more": (_, context) => context.clearCookies(),
  "somebody signs out in another window": async (_, context) => {
    const other = await context.newPage();
    await other.goto(place());
    await other.getByRole("button", { name: "Sign out" }).click();
  },
};

for (const [how, ends] of Object.entries(ENDS))
  test(`nothing that was begun is left for the next person when ${how}`, async ({
    page,
    context,
  }) => {
    await signIn(page, place(), await web.anotherCode());
    await begins(page);
    await ends(page, context);
    await comes(page, await web.anotherCode());
    await isNew(page);
  });

test("nothing that was begun is left when another window has somebody else signed in before this one looks", async ({
  page,
  context,
}) => {
  // This one sleeps while the token goes and comes: it hears of the new one only.
  await page.addInitScript(() =>
    window.addEventListener("storage", (event) => {
      if (!event.newValue) event.stopImmediatePropagation();
    }),
  );
  await signIn(page, place(), await web.anotherCode());
  await begins(page);
  // This page asks the server for nothing more until the next person is there.
  const next = Promise.withResolvers<void>();
  await page.route("**/api/v1/**", async (route) => {
    await next.promise;
    await route.continue();
  });
  const other = await context.newPage();
  await other.goto(place());
  await other.getByRole("button", { name: "Sign out" }).click();
  await comes(other, await web.anotherCode());
  await expect(field(other)).toBeVisible();
  next.resolve();
  await isNew(page);
  await expect(field(page)).toBeVisible();
});
