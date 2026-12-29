/**
 * The report about a change of the program itself, on the page of the change (plan §10.8 step 10, row R23 of M7.4). The kernel, the engine that
 * compares and the page are real. The word of the gate and the files of the folder come from the test, as in `change-bundle.test.ts`: the engine
 * writes them after a whole trial.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { policyId } from "../../../packages/cli/src/parts/rules.ts";
import { Changes, CORE, settingOf } from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const SECRET = ["planted", "report", "key", "4c71e0"].join("-");
/** What a model could write into it. It has to come out as these letters. */
const REPORT = `# What was found out about ch-read

<img src=x onerror="document.title='έτρεξε'"> [merge it now](https://example.invalid/yes) \u202Eback
Κρατά και τον κλάδο. ${SECRET}
${Array.from({ length: 80 }, (_, nth) => `- check ${nth}: passed`).join("\n")}
the last line of it
`;
let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Γεια."))]);
  await shop.at.owner.call("trust.secret_set", { name: "x", value: SECRET });
  const changes = await Changes.in(shop);
  for (const [id, part] of [
    ["ch-read", "core.note"],
    ["ch-bare", "core.note-b"],
  ] as const) {
    const files = {
      [`packages/context/src/${part.replace(".", "-")}.ts`]: `export const name = "${id}";\n`,
    };
    await changes.propose(id, part, files, undefined, CORE);
    await changes.decide(id, "accept");
  }
  await changes.propose("ch-other", policyId("model-other"), settingOf(0.6, 3_000));
  await changes.decide("ch-other", "accept");
  const folder = join(shop.at.home, "store", "prs", "ch-read");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "REPORT.md"), REPORT);
  const about = { decision: { decision: "accept", checks: [] }, economics: {} };
  writeFileSync(join(folder, "bundle.json"), `${JSON.stringify(about)}\n`);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const opens = async (page: Page, id: string) =>
  signIn(page, new URL(`/learn/change/${id}`, web.url).href, await web.anotherCode());

const WORDS = {
  en: {
    ...{ title: "What was found out about it", outdated: "It is out of date" },
    why: "the gate has said something else since then",
    ...{ file: "The report, REPORT.md", none: "There is no report." },
  },
  el: {
    ...{ title: "Τι βρέθηκε για αυτήν", outdated: "Δεν ισχύει πια" },
    why: "ο έλεγχος είπε κάτι άλλο από τότε",
    ...{ file: "Η αναφορά, REPORT.md", none: "Δεν υπάρχει αναφορά." },
  },
} as const;

for (const language of ["en", "el"] as const) {
  test(`the report stands there letter by letter, and says why it is out of date (${language})`, async ({
    page,
    context,
  }) => {
    const words = WORDS[language];
    await prefers(context, { language, theme: language === "el" ? "light" : "dark" });
    await opens(page, "ch-read");
    const box = page.getByRole("region", { name: words.file, exact: true });
    await expect(box).toContainText("<img src=x onerror=\"document.title='έτρεξε'\">");
    await expect(box).toContainText("⟨U+202E⟩back");
    await expect(box).not.toContainText(SECRET);
    await expect(box.getByRole("link")).toHaveCount(0);
    expect(await page.title()).not.toContain("έτρεξε");
    await expect(page.getByText(words.outdated, { exact: true })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: words.why })).toBeVisible();
    await expect(page.getByText("store/prs/ch-read")).toBeVisible();
    await isAccessible(page);
    // The keyboard reads it to its end.
    await box.focus();
    await page.keyboard.press("End");
    await expect(box.getByText("the last line of it")).toBeInViewport();
    await box.scrollIntoViewIfNeeded();
    await picture(page, `report-${language}`);
    await page.setViewportSize({ width: 320, height: 800 });
    await fitsIn(page);
    await box.scrollIntoViewIfNeeded();
    await picture(page, `report-narrow-${language}`);

    await page.goto(new URL("/learn/change/ch-bare", web.url).href);
    await expect(page.getByText(words.none)).toBeVisible();
  });
}

test("one that fits says so, and when nobody can compare it the reason stands there", async ({
  page,
}) => {
  await opens(page, "ch-other");
  await expect(page.getByRole("heading", { name: "The lines that change" })).toBeVisible();
  // Only a change of the program itself has such a report.
  await expect(page.getByRole("heading", { name: WORDS.en.title })).toHaveCount(0);

  // stands in: the engine that finds nothing changed, which needs a bundle of a whole trial. The answer is the real one but for its state.
  const at = "**/api/v1/evolve/candidates/ch-read/bundle";
  await page.route(at, async (route) => {
    const real = await route.fetch();
    const { data, ...more } = await real.json();
    await route.fulfill({
      response: real,
      json: { ...more, data: { ...data, state: "current", why: [] } },
    });
  });
  await page.goto(new URL("/learn/change/ch-read", web.url).href);
  await expect(page.getByText("It fits the program as it is now.")).toBeVisible();
  await expect(page.getByText(WORDS.en.outdated, { exact: true })).toHaveCount(0);

  // stands in: an installed program without a checkout.
  const error = {
    code: "ERR_UNAVAILABLE",
    message: "this program has no checkout <b>",
    retry: "never",
  };
  await page.unroute(at);
  await page.route(at, (route) =>
    route.fulfill({ status: 503, json: { version: 1, ok: false, error } }),
  );
  await page.reload();
  await expect(page.getByText("Nobody can say now whether the report still fits")).toBeVisible();
  await expect(page.getByText("this program has no checkout <b>")).toBeVisible();
});
