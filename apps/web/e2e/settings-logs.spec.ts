/** Logs (plan §14) through the real server and the real kernel. The page lists the traces of the runs: when each ended, how long it took,
 * how many of its steps failed. The rows keep the order of the server, and the numbers count only the rows that are shown. A secret that a
 * person typed as a goal never reaches the page, because a trace holds only the names, counts and times of its steps. */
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
    await expect(page.getByText("Traces shown")).toBeVisible();
    await expect(
      page.getByText("With a failed step, among those shown", { exact: true }),
    ).toBeVisible();
  });

  test("the rows keep the order of the server, and a trace's name leads to its own page", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const fine = {
      trace_id: "trace-fine",
      name: "Fine run",
      ended_utc: "2026-12-26T10:00:00Z",
      spans: 2,
      wall_ms: 900,
      errors: 0,
      project_id: null,
    };
    const failed = {
      trace_id: "trace-failed",
      name: "Failed run",
      ended_utc: "2026-12-26T09:00:00Z",
      spans: 3,
      wall_ms: 1_200,
      errors: 1,
      project_id: null,
    };
    // The server gives the fine trace first: the page must not move the failed one to the top.
    await page.route(/\/api\/v1\/traces(\?|$)/, (route) =>
      route.fulfill({ json: { ok: true, data: { items: [fine, failed], next_cursor: null } } }),
    );
    await openLogs(page, web);
    await settled(page);
    const list = page.getByRole("list", { name: "Recent traces" });
    await expect(list.getByRole("listitem").nth(0)).toContainText("Fine run");
    await expect(list.getByRole("listitem").nth(1)).toContainText("Failed run");
    await expect(page.getByText("Traces shown")).toBeVisible();
    await expect(page.getByRole("link", { name: "Fine run" })).toHaveAttribute(
      "href",
      "/history/trace/trace-fine",
    );
  });

  test("an error on More keeps the rows that are shown, and says so", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    const one = {
      trace_id: "trace-one",
      name: "Only run",
      ended_utc: "2026-12-26T10:00:00Z",
      spans: 1,
      wall_ms: 300,
      errors: 0,
      project_id: null,
    };
    // The first page is answered with one more page to come; that next page fails, as a server that is down would.
    await page.route(/\/api\/v1\/traces(\?|$)/, (route) => {
      if (new URL(route.request().url()).searchParams.has("cursor"))
        return route.fulfill({
          status: 500,
          json: { ok: false, error: { code: "ERR_INTERNAL", message: "down" } },
        });
      return route.fulfill({ json: { ok: true, data: { items: [one], next_cursor: "page-2" } } });
    });
    await openLogs(page, web);
    await settled(page);
    const list = page.getByRole("list", { name: "Recent traces" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(
      page.getByText(
        "The server did not answer. The rows above stay, and they may be old. Try again.",
      ),
    ).toBeVisible();
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("Only run");
  });

  test("a secret typed as a goal never reaches the page", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await openLogs(page, web);
    await untilListed(page);
    // The run rail beside the page names each run by its goal, as the person typed it. The page of the logs is the main part.
    await expect(page.getByRole("main")).not.toContainText(SECRET);
  });
});
