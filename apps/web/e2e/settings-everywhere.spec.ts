/** What holds for every page of the settings and of the memory (plan §14, H13), through the real command, kernel and server. The pages are
 * those of the two lists of the Studio, so a new page is in here without a word about it:
 * - A page never says that there is nothing when it has only not read it, and never shows an old answer as a new one.
 * - It stands in 320 pixels, also with letters of twice the size, with its data on it, in both languages.
 * - Everything on it can be reached with the keyboard, and it moves nothing for whoever wants no movement. */
import { KernelClient } from "@harness/protocol";
import type { Browser, Page } from "@playwright/test";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { putEverywhere } from "../../../packages/cli/test/support/everywhere.ts";
import { writeNote } from "../../../packages/cli/test/support/notes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { pages as memory } from "../src/studio/memory/pages.ts";
import { pages as settings } from "../src/studio/settings/pages.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const PAGES = [...settings, ...memory].map(({ path }) => path);
/** Pages of what a person has: in a fresh home they say that there is nothing, in the other home here they do not. */
const OF_A_PERSON = [
  ...["jobs", "channels", "skills", "tools", "persona", "logs"].map((one) => `/settings/${one}`),
  ...["/learn/memory/inbox", "/learn/memory/map"],
];
const WORD = "ordinaryword";
/** What a page says when it could not read something. */
const WENT_WRONG = /This does not work now|could not be read/;

let empty: Stage;
let full: Stage;
let emptyWeb: Web;
let fullWeb: Web;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  empty = await Stage.open();
  await empty.shop.scene([says(text("Γεια."))]);
  emptyWeb = await empty.web();
  full = Stage.in(await Workshop.open({ keepsSecrets: true }));
  await full.shop.scene([says(text("Έτοιμο."))]);
  await putEverywhere(full.shop, WORD);
  await writeNote(full.shop, {
    ...{ rel: "20_semantic/waiting-here.md", title: "Waiting here" },
    ...{ body: "The project of this page.", head: ["probation: yes"] },
  });
  await writeNote(full.shop, {
    ...{ rel: "10_episodic/in-force.md", title: "In force" },
    body: "The project of this page.",
  });
  fullWeb = await full.web();
});
test.afterAll(async () => {
  await full.close();
  await empty.close();
});

const at = (web: Web, path: string) => `${new URL(web.url).origin}${path}`;
const READS = /\/api\/v1\/(?!auth\/)/;

/** The page has read what it shows. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 }).last()).toBeVisible();
  await expect(
    page.getByText(/(?:Loading|Φορτώνει|Searching|Ψάχνω|Still reading|Διαβάζεται ακόμη)…/),
  ).toHaveCount(0);
}

/** Every text of the page that stands alone: a sentence, a name or a value, with what it is the value of. */
const said = (page: Page) =>
  page.getByRole("main").evaluate((main) => {
    const texts = [...main.querySelectorAll("*")]
      .filter((one) => one.childElementCount === 0 && one.checkVisibility())
      .map((one) => {
        const name = one.closest("dd")?.previousElementSibling?.textContent ?? "";
        return `${name}|${one.textContent?.trim() ?? ""}`;
      });
    return [...new Set(texts)].filter((one) => !one.endsWith("|"));
  });

/** A visit of its own, with what the server answers. */
async function visit(
  browser: Browser,
  web: Web,
  path: string,
  answers?: "nothing" | "an error",
): Promise<{ texts: string[]; close: () => Promise<void>; page: Page }> {
  const context = await browser.newContext();
  await prefers(context, { language: "en" });
  const page = await context.newPage();
  if (answers !== undefined)
    await page.route(READS, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      if (answers === "nothing") return;
      await route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: { code: "ERR_UNAVAILABLE", message: "it is gone", retry: "after_reconcile" },
        },
      });
    });
  await signIn(page, at(web, path), await web.anotherCode());
  if (answers === "nothing") await page.waitForTimeout(1_000);
  else await settled(page);
  return { page, texts: await said(page), close: () => context.close() };
}

for (const path of PAGES)
  test(`${path} never says that there is nothing when it has not read it`, async ({ browser }) => {
    const nothing = await visit(browser, emptyWeb, path);
    const something = await visit(browser, fullWeb, path);
    // What the page says only because the home is empty.
    const onlyEmpty = nothing.texts.filter((one) => !something.texts.includes(one));
    if (OF_A_PERSON.includes(path)) expect(onlyEmpty).not.toEqual([]);
    const failed = await visit(browser, emptyWeb, path, "an error");
    const waiting = await visit(browser, emptyWeb, path, "nothing");
    expect
      .soft(
        failed.texts.filter((one) => onlyEmpty.includes(one)),
        "said after an error",
      )
      .toEqual([]);
    expect
      .soft(
        waiting.texts.filter((one) => onlyEmpty.includes(one)),
        "said before any answer",
      )
      .toEqual([]);
    // It says that something went wrong, and offers to try again.
    await expect.soft(failed.page.getByRole("main")).toContainText(WENT_WRONG);
    for (const one of [nothing, something, failed, waiting]) await one.close();
  });

for (const language of ["el", "en"])
  for (const path of PAGES)
    test(`${path} with its data stands in 320 pixels, with large letters and with nothing that moves, ${language}`, async ({
      page,
      context,
    }) => {
      await prefers(context, { language, theme: language === "el" ? "light" : "dark" });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 320, height: 640 });
      await signIn(page, at(fullWeb, path), await fullWeb.anotherCode());
      await settled(page);
      for (const size of ["100%", "200%"]) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value;
        }, size);
        await fitsIn(page);
        await isAccessible(page);
        await picture(page, `full${path.replaceAll("/", "-")}-${size}-${language}`, true);
      }
      const moving = await page.evaluate(() =>
        document
          .getAnimations()
          .filter((one) => Number(one.effect?.getComputedTiming().duration ?? 0) > 1)
          .map((one) => (one as CSSAnimation).animationName ?? "a transition"),
      );
      expect(moving).toEqual([]);
    });

for (const path of PAGES)
  test(`${path} can be used with the keyboard alone: everything on it is reached and is seen`, async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, at(fullWeb, path), await fullWeb.anotherCode());
    await settled(page);
    // One tab stop is enough for a group of choices: the arrow keys go through the group.
    const all = await page.getByRole("main").evaluate((main) => {
      const those = [
        ...main.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex='0']",
        ),
      ].filter((one) => one.checkVisibility() && one.tabIndex >= 0);
      const groups = new Set<string>();
      return those
        .filter((one) => {
          if (!(one instanceof HTMLInputElement) || one.type !== "radio") return true;
          if (groups.has(one.name)) return false;
          groups.add(one.name);
          return true;
        })
        .map((one, at) => {
          one.dataset.stop = `${at}`;
          return one.outerHTML.slice(0, 120);
        });
    });
    await page.getByRole("main").focus();
    const seen = new Set<string>();
    const unseen: string[] = [];
    for (let press = 0; press < all.length + 5; press += 1) {
      await page.keyboard.press("Tab");
      const now = await page.evaluate(() => {
        const one = document.activeElement as HTMLElement | null;
        if (one === null || one.closest("main") === null) return null;
        const radio = one instanceof HTMLInputElement && one.type === "radio";
        const stop = radio
          ? document.querySelector<HTMLElement>(`input[name="${CSS.escape(one.name)}"][data-stop]`)
          : one;
        const { top, bottom } = one.getBoundingClientRect();
        // The mark can stand on what is around it, such as the box of a choice.
        const marked = [one, one.parentElement, one.closest("label")].some((it) => {
          if (it === null) return false;
          const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(it);
          return (outlineStyle !== "none" && outlineWidth !== "0px") || boxShadow !== "none";
        });
        return {
          stop: stop?.dataset.stop ?? "",
          isSeen: marked && bottom > 0 && top < innerHeight,
          html: one.outerHTML.slice(0, 120),
        };
      });
      if (now === null) break;
      seen.add(now.stop);
      if (!now.isSeen) unseen.push(now.html);
    }
    expect(all.filter((_, at) => !seen.has(`${at}`))).toEqual([]);
    expect(unseen).toEqual([]);
  });

test("a page whose session has ended says no success, and asks for a code", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, at(emptyWeb, "/settings"), await emptyWeb.anotherCode());
  const growth = page.getByRole("switch", { name: "Growth" });
  await expect(growth).toHaveAttribute("aria-checked", "false");
  await context.clearCookies();
  await growth.click();
  await expect(page.getByRole("textbox", { name: /code/i })).toBeVisible();
  await expect(page.getByText("Saved")).toHaveCount(0);
  const { growth_enabled } = await empty.shop.at.owner.call("guards.killswitch_status", {});
  expect(growth_enabled).toBe(false);
});

test("a webhook whose answer was lost is not called added, and the same press again shows its secret", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "en" });
  await signIn(page, at(emptyWeb, "/settings/channels"), await emptyWeb.anotherCode());
  const sent: string[] = [];
  let isGone = true;
  await page.route("**/api/v1/webhooks", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(route.request().postDataJSON().command_id);
    const answer = await route.fetch();
    if (isGone) return route.abort();
    await route.fulfill({ response: answer });
  });
  await page.getByRole("textbox", { name: "Name" }).fill("lost-answer");
  await page.getByRole("textbox", { name: "Event" }).fill("push");
  const add = page.getByRole("button", { name: "Add the webhook" });
  // Twice at once is one wish.
  await add.dblclick();
  await expect(page.getByRole("alert")).toContainText("nobody knows whether it was done");
  await expect(page.getByText("Added.")).toHaveCount(0);
  expect(sent).toHaveLength(1);
  isGone = false;
  await add.click();
  await expect(page.getByText("Added. Its secret is shown below, once.")).toBeVisible();
  await expect(page.getByText(/^whsec_/)).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
});

test("a kernel that crashes takes no saved state with it, and the page ends with what the kernel has", async ({
  page,
  context,
}) => {
  const own = await Stage.open();
  try {
    await own.shop.scene([says(text("Γεια."))]);
    const web = await own.web();
    const lab = Lab.in(own.shop.at);
    await prefers(context, { language: "en" });
    await signIn(page, at(web, "/settings"), await web.anotherCode());
    const growth = page.getByRole("switch", { name: "Growth" });
    await growth.click();
    await expect(growth).toHaveAttribute("aria-checked", "true");
    await lab.crash();
    // The server starts another one by itself, as every command does. Whatever the press ends with, the page shows the state of the kernel.
    await growth.click();
    await expect(
      page.getByText(/^(?:Saved|The kernel|The server|It could not)/).first(),
    ).toBeVisible();
    await page.reload();
    await expect(growth).toBeVisible();
    // Asked by a program that has nothing to do with the page.
    const kernel = await KernelClient.connect({ appHome: own.shop.at.home, as: "owner" });
    const { growth_enabled } = await kernel.call("guards.killswitch_status", {});
    kernel.close();
    await expect(growth).toHaveAttribute("aria-checked", `${growth_enabled}`);
    await page.goto(at(web, "/settings/limits"));
    await settled(page);
    await expect(page.getByRole("main")).not.toContainText(WENT_WRONG);
  } finally {
    await own.close();
  }
});

/** Lists that come whole, each with a row as the server gives it. */
const WHOLE_LISTS = [
  {
    path: "/settings/channels",
    asks: /\/api\/v1\/webhooks$/,
    data: (rows: number) => ({
      items: Array.from({ length: rows }, (_, at) => ({
        ...{ name: `hook-${at}`, event: "push", secret: `hook-${at}` },
        ...{ has_secret: true, waiting: 0 },
      })),
    }),
    last: "/hooks/hook-9999",
    field: "Name",
  },
  {
    path: "/settings/tools",
    asks: /\/api\/v1\/mcp$/,
    data: (rows: number) => ({
      notes: [],
      servers: Array.from({ length: rows }, (_, at) => ({
        ...{ name: `tool-${at}`, kind: "stdio", runs: "node", variables: [], from: "own" },
        ...{ path: "config/mcp.json", is_hidden: false, without: [] },
      })),
    }),
    last: "tool-9999",
    field: "Name of the server",
  },
] as const;

for (const { path, asks, data, last, field } of WHOLE_LISTS)
  test(`${path} with ten thousand rows shows them all, and one can still write on it`, async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(asks, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { ok: true, data: data(10_000) } })
        : route.continue(),
    );
    await signIn(page, at(emptyWeb, path), await emptyWeb.anotherCode());
    await expect(page.getByText(last, { exact: true }).first()).toBeAttached();
    const name = page.getByRole("textbox", { name: field, exact: true });
    const began = Date.now();
    await name.pressSequentially("typed");
    await expect(name).toHaveValue("typed");
    expect(Date.now() - began).toBeLessThan(5_000);
  });
