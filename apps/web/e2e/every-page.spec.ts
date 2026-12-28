/**
 * Every page of the Studio at the four widths, in both themes and both languages, with a home that has something on it (plan §18 G:M7#5, H13). The
 * list is made out of the folders from which the program takes its pages (`src/app/pages.ts`), so a new page is in here without a word about it.
 * On each one: nothing in the console and no request to anybody else (`support/pages.ts`), nothing outside of the window, the rules of WCAG that a
 * program can check, no table with a broken word, and the keyboard alone is enough.
 */
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { putEverywhere } from "../../../packages/cli/test/support/everywhere.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import type { PageEntry } from "../src/app/page-entry.ts";
import { everythingIsReached } from "./support/keys.ts";
import { settled, stands } from "./support/looks.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const STUDIO = new URL("../src/studio/", import.meta.url);
const folders = readdirSync(STUDIO).filter((name) =>
  existsSync(fileURLToPath(new URL(`${name}/pages.ts`, STUDIO))),
);
const files = await Promise.all(
  folders.map((name) => import(new URL(`${name}/pages.ts`, STUDIO).href)),
);
const PATHS = (files as { pages: readonly PageEntry[] }[]).flatMap(({ pages }) =>
  pages.map(({ path }) => path),
);
/** Pages that show one thing: what stands behind their address when somebody has chosen it. */
const OF_ONE: Readonly<Record<string, "run" | "change">> = {
  "/history/run": "run",
  "/history/trace": "run",
  "/learn/change": "change",
};
/** Each width with the theme and the language that it is looked at in: every theme and every language at every width. */
const WIDTHS = { 320: 800, 390: 844, 768: 1024, 1440: 900 };
const LOOKS = [
  { theme: "dark", language: "el" },
  { theme: "light", language: "en" },
];

let stage: Stage;
let web: Web;
let behind: Readonly<Record<"run" | "change", string>>;
test.beforeAll(async () => {
  test.setTimeout(300_000);
  stage = Stage.in(await Workshop.open({ keepsSecrets: true }));
  await stage.shop.scene([says(text("Έτοιμο."))]);
  const { run_id, candidate } = await putEverywhere(stage.shop, "a_word_with_many_letters_in_it");
  behind = { run: run_id, change: candidate.id };
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
async function opens(page: Page, path: string): Promise<void> {
  await signIn(page, `${origin()}${path}`, await web.anotherCode());
  await settled(page);
}

test("the list has every page that the program has", () => {
  expect(PATHS.length).toBeGreaterThan(30);
  expect(new Set(PATHS).size).toBe(PATHS.length);
  const known: readonly string[] = PATHS;
  expect(Object.keys(OF_ONE).filter((path) => !known.includes(path))).toEqual([]);
});

const ADDRESSES = PATHS.flatMap((path) => {
  const one = OF_ONE[path];
  return one === undefined
    ? [{ path, one }]
    : [
        { path, one: undefined },
        { path, one },
      ];
});
for (const { path, one } of ADDRESSES) {
  const address = () => (one === undefined ? path : `${path}/${behind[one]}`);
  const name = one === undefined ? path : `${path} of a ${one}`;
  for (const { theme, language } of LOOKS)
    test(`${name} stands at 320, 390, 768 and 1440 pixels, ${theme}, ${language}`, async ({
      page,
      context,
    }) => {
      await prefers(context, { theme, language });
      await opens(page, address());
      for (const [width, height] of Object.entries(WIDTHS)) {
        await page.setViewportSize({ width: Number(width), height });
        await stands(page, `every${name.replaceAll(/[/ ]/g, "-")}-${width}-${theme}`);
      }
    });

  test(`${name} needs no mouse`, async ({ page, context }) => {
    await prefers(context, { language: "el" });
    await opens(page, address());
    await everythingIsReached(page);
  });
}
