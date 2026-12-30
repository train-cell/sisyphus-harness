/** Skills (plan H9, §14) through the real server and the real memory program. The page lists the skills of the person, puts one away or
 * keeps it, and brings it back. Nothing runs from the page: a skill is read by the AI only when a run asks for it. */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("skills", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/skills`, await web.anotherCode());
  };

  test("lists the skills of the person with what each one does and where it comes from", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Skills" })).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: "greek-text" });
    await expect(row).toContainText("Rules for Greek text");
    await expect(row).toContainText("Built in");
    // Nobody counts in a fresh home, and the page says how that begins.
    await expect(row).toContainText("Not counted");
    await expect(page.getByText(/ flags set evolve\.observe on$/).first()).toBeVisible();
    await page.route(/\/api\/v1\/skills(\?|$)/, async (route) => {
      const answer = await (await route.fetch()).json();
      // Only the counts are made up: a real count of the kernel stands in `packages/cli/test/web/setup.test.ts`.
      const [first, ...others] = answer.data.skills as { skill: string }[];
      const at = "2026-12-28T09:00:00.000Z";
      answer.data.counts_use = true;
      answer.data.skills = [
        { ...first, uses: 3, last_used_utc: at },
        ...others.map((one) => ({ ...one, uses: 0, last_used_utc: null })),
      ];
      await route.fulfill({ json: answer });
    });
    await page.reload();
    await expect(page.getByText(/^Last .*2026.*, 3 times in all$/)).toBeVisible();
    await expect(page.getByText("Never used").first()).toBeVisible();
    await expect(page.getByText(/ flags set evolve\.observe on$/)).toHaveCount(0);
    // Without a tokenizer of the model the size of the list is an estimate, and the page says so in words.
    const listing = page.getByRole("region", { name: "What the AI reads of them" });
    await expect(listing).toContainText(/\d tokens, estimated/);
    await expect(listing).not.toContainText("estimate-without");
  });

  test("a skill is kept only after a yes, and let go the same way", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const row = page.getByRole("listitem").filter({ hasText: "greek-text" });
    await row.getByRole("button", { name: "Keep" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Keep the skill" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect(row).toContainText("Kept");
    await row.getByRole("button", { name: "Let go" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Let go of the skill" }).click();
    await expect(row).not.toContainText("Kept");
  });

  test("a skill is put away after a yes, is listed as put away, and comes back with the undo", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const row = page.getByRole("listitem").filter({ hasText: "greek-text" });
    await row.getByRole("button", { name: "Put away" }).click();
    await expect(page.getByRole("dialog")).toContainText("Put away greek-text?");
    await page.getByRole("dialog").getByRole("button", { name: "Put the skill away" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Put away" })).toBeVisible();
    const away = page.getByRole("list", { name: "Put away" });
    await expect(away.getByRole("listitem").filter({ hasText: "greek-text" })).toBeVisible();
    // The curator names only the ID of such a skill, so the page may not say where it came from or what it asks for.
    await expect(away).not.toContainText("Installed by you");
    await expect(away).not.toContainText("Asks for");
    await away
      .getByRole("listitem")
      .filter({ hasText: "greek-text" })
      .getByRole("button", { name: "Bring back" })
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "Bring the skill back" }).click();
    await expect(page.getByRole("list", { name: "Put away" })).toHaveCount(0);
    await expect(page.getByRole("listitem").filter({ hasText: "greek-text" })).toBeVisible();
  });

  test("says that nothing runs from the page, and where a yes of a review waits", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByText("Nothing runs from this page.")).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: "Review" })).toHaveAttribute(
      "href",
      "/review",
    );
  });

  for (const [size, [width, height]] of Object.entries({
    narrow: [320, 800],
    phone: [390, 844],
    middle: [768, 1024],
    wide: [1440, 900],
  } as const))
    for (const [theme, language] of [
      ["dark", "el"],
      ["light", "en"],
      ["dark", "en"],
      ["light", "el"],
    ] as const)
      test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await open(page);
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Skills|Δεξιότητες)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-skills-${size}-${theme}-${language}`, true);
      });
});

/** A secret in the body of a skill of the project. The page shows a skill's name and description, never its body, so it must not come. */
const SKILL_SECRET = ["planted", "skill", "value", "8d2e44"].join("-");

test.describe("skills, a secret in the body of a project skill", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    mkdirSync(stage.shop.inProject(".claude/skills/planted-skill"), { recursive: true });
    writeFileSync(
      stage.shop.inProject(".claude/skills/planted-skill/SKILL.md"),
      `---\nname: planted-skill\ndescription: Notes for the planted check\n---\n\nUse the key ${SKILL_SECRET} when the check asks.\n`,
    );
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("the description of the skill shows, and the secret in its body never does", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${new URL(web.url).origin}/settings/skills`, await web.anotherCode());
    await expect(page.getByText("Notes for the planted check")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(SKILL_SECRET);
  });
});

test.describe("skills, in the language of the page", () => {
  let stage: Stage;
  let web: Web;
  const SHIPPED = readdirSync(new URL("../../../defaults/skills/", import.meta.url));
  /** One has the name of a skill that came with the program. Both are in the list, each with its own words. */
  const OWN = {
    "rain-check": "Looks whether it rains before a walk",
    "review-diff": "The way of this team to look at a change",
    βόλτα: "Κοιτά αν βρέχει πριν από μια βόλτα",
  };

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    for (const [name, description] of Object.entries(OWN)) {
      const folder = stage.shop.inProject(`.claude/skills/${name}`);
      mkdirSync(folder, { recursive: true });
      const head = `---\nname: ${name}\ndescription: ${description}\n---\n`;
      writeFileSync(`${folder}/SKILL.md`, `${head}\nLook out of the window.\n`);
    }
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/skills`, await web.anotherCode());
    await settled(page);
  };
  const rowOf = (page: Page, name: string) =>
    page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });

  test("every skill that came with the program says in Greek what it does, and one of somebody else stays as it was written", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    expect(SHIPPED.length).toBeGreaterThan(5);
    const silent: string[] = [];
    for (const name of SHIPPED) {
      // Its name, and then what it does.
      const row = rowOf(page, name).filter({ hasText: "Ήρθε με το harness" });
      const about = row.locator("> p").nth(1);
      const isMarked = (await about.getAttribute("lang")) !== null;
      if (isMarked || !/[α-ω]{3}/.test(await about.innerText())) silent.push(name);
    }
    expect(silent).toEqual([]);
    for (const name of ["rain-check", "review-diff"] as const)
      await expect(page.getByText(OWN[name], { exact: true })).toHaveAttribute("lang", "en");
    await isAccessible(page);
  });

  test("on the English page a description in Greek says that it is Greek", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await expect(page.getByText(OWN.βόλτα)).toHaveAttribute("lang", "el");
    await expect(rowOf(page, "find-cause").locator("> p").nth(1)).toHaveText(
      /^Finds the cause of an error/,
    );
  });
});
