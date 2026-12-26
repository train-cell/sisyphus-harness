/** Logs (plan §14) through the real server and the real kernel. The page lists the traces of the runs: when each ended, how long it took,
 * how many of its steps failed. Errors come first. A secret that a person typed as a goal never reaches the page, because a trace holds only
 * the names, counts and times of its steps. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** A word of a key, typed as part of a goal. It must not be in a trace of the page. Built from parts, so no file holds a word that looks like a key. */
const SECRET = ["planted", "goal", "key", "2b9f07"].join("-");
const GOAL = `Γεια, το κλειδί είναι ${SECRET}`;

const openLogs = async (page: Page, web: Web) => {
  await signIn(page, `${new URL(web.url).origin}/settings/logs`, await web.anotherCode());
};

/** The run is detached, so its trace can come after the page has read the list: the page is read again until the trace is there. */
async function untilListed(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.reload();
        await settled(page);
        return page.getByRole("list", { name: "Recent traces" }).count();
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
}

test.describe("logs, a fresh shop", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("a fresh shop has no trace yet, and the page says when one comes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await openLogs(page, web);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Logs" })).toBeVisible();
    await expect(page.getByText("No trace yet.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Recent traces" })).toHaveCount(0);
  });

  test("the metrics are a link to their own page, not a copy", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await openLogs(page, web);
    await settled(page);
    await expect(page.getByRole("main").getByRole("link", { name: "Metrics" })).toHaveAttribute(
      "href",
      "/metrics",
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
        await openLogs(page, web);
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Logs|Καταγραφές)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-logs-${size}-${theme}-${language}`, true);
      });
});

// The traces come from the hooks: each step of a run is one span, written by a hook that the owner has approved and switched on. In a fresh
// profile the hooks are off, so no step writes a span and no trace appears (that is why the first version of this stage found none). The
// stage below approves one hook and switches the hooks on, and its model takes one read step, then says the answer.
test.describe("logs, after a run", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      says(text("Έτοιμο.")),
    ]);
    const folder = join(stage.shop.at.home, "hooks", "planted-check");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "check.mjs"), "process.exit(0);\n");
    writeFileSync(
      join(folder, "hook.json"),
      JSON.stringify({
        hook_id: "planted-check",
        event: "PreToolUse",
        priority: 50,
        security: false,
        timeout_ms: 2000,
        command: ["node", "check.mjs"],
      }),
    );
    const approved = await stage.shop.cli(["hooks", "approve", "planted-check", "--yes"]);
    if (approved.exit !== 0) throw new Error(approved.screen);
    const said = await stage.shop.cli(["flags", "set", "hooks.enabled", "on"]);
    if (said.exit !== 0) throw new Error(said.screen);
    web = await stage.web();
    await stage.begins(GOAL, "--check", "true");
  });
  test.afterAll(() => stage.close());

  test("after a run, its traces are listed with their numbers", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await openLogs(page, web);
    await untilListed(page);
    await expect(page.getByText("Traces listed")).toBeVisible();
    await expect(page.getByText("With a failed step", { exact: true })).toBeVisible();
  });

  test("a secret typed as a goal never reaches the page", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await openLogs(page, web);
    await untilListed(page);
    // The run rail beside the page names each run by its goal, as the person typed it. The page of the logs is the main part.
    await expect(page.getByRole("main")).not.toContainText(SECRET);
  });
});
