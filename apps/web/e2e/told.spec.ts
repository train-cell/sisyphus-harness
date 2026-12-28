/** What only the log of a run said before, in the Studio and on the phone: what went along with the words, and a long wait with its hour. */
import { writeFileSync } from "node:fs";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { type PageInside, pageInside } from "../../../packages/cli/test/support/page-inside.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { phoneIn } from "./support/phone.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let inside: PageInside;
let run = "";
let going: Promise<unknown> = Promise.resolve();
test.beforeAll(async () => {
  stage = await Stage.open();
  const limited = { chunks: [], finish: { error: { status: 429, retry_after_ms: 600_000 } } };
  await stage.shop.scene([limited, says(text("Έτοιμο"))]);
  writeFileSync(stage.shop.inProject(".env"), "KEY=1\n");
  const goal = "Δες το @a.txt και το @.env";
  going = stage.shop.cli(["run", "--no-check", "-m", "ask", "--wait-for-limit=1", goal]);
  await expect
    .poll(async () => {
      const { runs } = await stage.shop.at.system.call("run.list", { open: true, limit: 1 });
      run = runs[0]?.run_id ?? "";
      if (run === "") return "";
      const asked = { run_id: run, after_seq: 0 };
      return JSON.stringify((await stage.shop.at.system.call("run.events", asked)).events);
    })
    .toContain('"until"');
  web = await stage.web();
  inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
});
test.afterAll(async () => {
  await stage.shop.cli(["cancel", run]);
  await going;
  await inside.close();
  await stage.close();
});

for (const language of ["el", "en"] as const) {
  test(`the Studio says what went along and until when the run waits (${language})`, async ({
    page,
    context,
  }) => {
    await prefers(context, { language, theme: language === "el" ? "dark" : "light" });
    await signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());
    const words = {
      el: ["Αυτά πήγαν στο μοντέλο", "Αυτό δεν πήγε", "συνεχίζει μόνη της", "Περιμένει να λήξει"],
      en: ["This went to the model", "This did not go", "goes on by itself", "Waits for the limit"],
    }[language];
    const line = (part = "") => page.getByRole("listitem").filter({ hasText: part });
    await expect(line(words[0])).toContainText("a.txt");
    await expect(line(words[1])).toContainText(".env is not attached: a rule closes it");
    // The hour is of the clock and the language of this window.
    await expect(line(words[2]).locator("time")).toHaveText(/\d{1,2}:\d\d/u);
    await expect(page.getByText(words[3] ?? "").first()).toBeVisible();
    await isAccessible(page);
    await picture(page, `told-${language}`);
    await page.setViewportSize({ width: 320, height: 800 });
    // A narrow window shows one part at a time, as soon as the page has heard of its size.
    await expect(page.getByRole("tab")).toHaveCount(4);
    await fitsIn(page);
    await picture(page, `told-narrow-${language}`);
  });
}

test.describe("the phone", () => {
  test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });

  test("says the same, with the hour of its own clock", async ({ context }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, inside.server, "Told phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    const line = (part: string) => phone.locator("li.turn").filter({ hasText: part });
    await expect(line("This went to the model")).toContainText("a.txt");
    await expect(line("This did not go")).toContainText(".env is not attached: a rule closes it");
    await expect(line("goes on by itself at this time")).toContainText(/\d{1,2}:\d\d/u);
    await fitsIn(phone);
    await picture(phone, "told-phone");
  });
});
