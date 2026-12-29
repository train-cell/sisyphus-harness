/**
 * /learn/parts (plan §10; M7.4 R11): the plugins in use, not in use, archived and restored. The page reads the kernel and the terminal's words; nothing here opens a
 * link by itself, and a change of the page is not a route of this page. The runs are real; only the model is played.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { Changes, NIGHT, SETTING, settingOf } from "../../../packages/cli/test/support/changes.ts";
import { Strangers, TEMPLATE } from "../../../packages/cli/test/support/strangers.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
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

const pageUrl = () => `${new URL(web.url).origin}/learn/parts`;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: /^(?:Plugins in use|Πρόσθετα σε χρήση)$/ });
const notBuilt = (page: Page) => page.getByText(/not built yet|δεν έχει φτιαχτεί ακόμη/i);

test("the page is shown, and not the words that it is not built yet", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(heading(page)).toBeVisible();
  await expect(notBuilt(page)).toHaveCount(0);
});

test("an empty page says so in words of a person", async ({ page }) => {
  await signIn(page, pageUrl(), await web.anotherCode());
  await expect(page.getByText(/No plugin yet|Κανένα πρόσθετο ακόμη/)).toBeVisible();
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "dark", language: "el" },
  { width: 1440, theme: "light", language: "en" },
] as const;

test("the page fits and is accessible at every size, theme and language", async ({ browser }) => {
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, pageUrl(), await web.anotherCode());
    await expect(heading(page)).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `learn-parts-${width}-${theme}-${language}`, true);
    await context.close();
  }
});

test("a plugin that a person puts away and brings back moves from one list to the other, and its 30 days begin anew", async ({
  browser,
}) => {
  const shop = await Workshop.open({ keepsSecrets: true });
  const other = Stage.in(shop);
  try {
    const changes = await Changes.in(shop);
    await changes.tried("cand-room", SETTING, settingOf(0.7, 0));
    // Nobody knows what a run works with that has not begun, and such a plugin stays where it is.
    await shop.at.owner.call("run.cancel", { run_id: NIGHT, reason: "user_cancelled" });
    const here = await other.web();
    /** The plugin stands in this list and in no other one, with these words. */
    const shows = async (language: "en" | "el", group: string, ...lines: readonly string[]) => {
      const context = await browser.newContext();
      await prefers(context, { language });
      const page = await context.newPage();
      await signIn(page, new URL("/learn/parts", here.url).href, await here.anotherCode());
      const list = page.getByRole("region", { name: group });
      await expect(list.getByRole("listitem")).toHaveCount(1);
      for (const line of [SETTING, ...lines]) await expect(list).toContainText(line);
      await expect(page.getByRole("main").getByText(SETTING)).toHaveCount(1);
      await context.close();
    };
    await shows("en", "In use", "in use", "new: 0 of its first 30 days");
    expect((await shop.cli(["plugins", "archive", SETTING, "--yes"])).exit).toBe(0);
    await shows("en", "Archived", "in the archive", "you can bring it back with every byte");
    await shows("el", "Στο αρχείο", "στο αρχείο", "μπορείς να το φέρεις πίσω ολόκληρο");
    expect((await shop.cli(["plugins", "restore", SETTING])).exit).toBe(0);
    await shows(
      "el",
      "Σε χρήση",
      "σε χρήση",
      "νέο: 0 από τις πρώτες 30 μέρες του",
      "Επέστρεψε στις ",
    );
  } finally {
    await other.close();
  }
});

test("a plugin whose account knows that it came back says the day, and one whose account does not know it says nothing", async ({
  page,
}) => {
  const plugin = (organ_id: string) => ({
    organ_id,
    kind_text: "Skills and hooks",
    state: "active",
    state_text: "in use",
    reason_text: "new: 0 of its first 30 days",
    numbers: { uses: 0 },
  });
  // stands in: the server's answer about two plugins, one of them with an account that an older program wrote.
  await page.route(/\/api\/v1\/organs/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          plugins: {
            kind: "answered",
            organs: [
              { ...plugin("skill-back"), came_back_utc: "2026-12-20T10:00:00Z" },
              plugin("skill-quiet"),
            ],
          },
        },
      },
    }),
  );
  await prefers(page.context(), { language: "en" });
  await signIn(page, pageUrl(), await web.anotherCode());
  const one = (id: string) => page.getByRole("listitem").filter({ hasText: id });
  await expect(one("skill-back")).toContainText(/It came back on 20 Dec 2026/);
  await expect(one("skill-quiet")).toContainText("in use");
  await expect(one("skill-quiet")).not.toContainText("came back");
});

test("a plugin that a person has added stands on its way into use, with what begins its trial, and one that nobody can try says so", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  const other = Stage.in(shop);
  const strangers = new Strangers();
  try {
    await Changes.in(shop);
    await shop.scene([says(text("Γεια."))]);
    expect((await shop.cli(["flags", "set", "evolve.propose", "on"])).exit).toBe(0);
    const template = join(TEMPLATE, "..", "toolpack_template");
    const few = strangers.folder(template, "guest-few");
    const cases = JSON.parse(readFileSync(join(few, "cases.json"), "utf8"));
    cases.positive.length = 11;
    writeFileSync(join(few, "cases.json"), JSON.stringify(cases));
    for (const folder of [strangers.folder(template, "guest-whole"), few]) {
      const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
        ...{ isTerminal: true, replies: [["with these rights?", "y"]] },
      });
      expect(done.exit, done.out + done.err).toBe(0);
    }
    const here = await other.web();
    const LINES = {
      en: {
        list: "On their way into use",
        others: ["In use", "Not in use", "Archived"],
        whole: ["waits for its trial", "set aside: at most 68,580,000 tokens", "evolve prove "],
        few: ["nobody can try it", "nothing is set aside for its trial", "undo "],
        more: "What guest-whole would change",
      },
      el: {
        list: "Στον δρόμο για χρήση",
        others: ["Σε χρήση", "Εκτός χρήσης", "Στο αρχείο"],
        whole: ["περιμένει τη δοκιμή του", "κρατήθηκαν το πολύ 68.580.000 tokens", "evolve prove "],
        few: ["κανείς δεν μπορεί να το δοκιμάσει", "δεν έχει κρατηθεί τίποτα", "undo "],
        more: "Τι θα άλλαζε το guest-whole",
      },
    } as const;
    for (const language of ["en", "el"] as const) {
      const context = await browser.newContext();
      await prefers(context, { language, theme: language === "en" ? "dark" : "light" });
      const page = await context.newPage();
      await page.setViewportSize({ width: 320, height: 900 });
      await signIn(page, new URL("/learn/parts", here.url).href, await here.anotherCode());
      const lines = LINES[language];
      const list = page.getByRole("region", { name: lines.list });
      await expect(list.getByRole("listitem")).toHaveCount(2);
      const row = (id: string) => list.getByRole("listitem").filter({ hasText: id });
      for (const line of lines.whole) await expect(row("guest-whole")).toContainText(line);
      for (const line of lines.few) await expect(row("guest-few")).toContainText(line);
      // Neither is in use, so it stands in no other list.
      for (const name of lines.others)
        await expect(page.getByRole("region", { name, exact: true })).toHaveCount(0);
      await fitsIn(page);
      await isAccessible(page);
      await picture(page, `learn-parts-coming-320-${language}`, true);
      // By keyboard to the change itself.
      const link = list.getByRole("link", { name: lines.more });
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/learn\/change\/cand-/);
      await context.close();
    }
  } finally {
    strangers.close();
    await other.close();
  }
});
