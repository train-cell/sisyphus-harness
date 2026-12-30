/** Hooks (plan §12, H9, §14) through the real server and the real hook reader. The page lists the hooks of the product and of the person,
 * each with its state, the step at which it runs and what it said lately. It starts nothing and approves nothing: that stays with the
 * terminal. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** A hook of the person that nobody has approved. Its command carries a word that must never reach a page. */
// Built from parts, so that no file of the project holds a word that looks like a key.
const SECRET = ["planted", "hook", "value", "7f3a91"].join("-");

test.describe("hooks", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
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
        command: ["node", "check.mjs", `--token=${SECRET}`],
      }),
    );
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/hooks`, await web.anotherCode());
  };

  test("lists the hooks with their state and the step at which each one runs", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Hooks" })).toBeVisible();
    await expect(page.getByText("Off. No hook runs until you switch them on.")).toBeVisible();
    const product = page.getByRole("listitem").filter({ hasText: "protected-path" });
    await expect(product).toContainText("Runs at");
    await expect(product).toContainText("PreToolUse");
    await expect(product).toContainText("A security check");
    const own = page.getByRole("listitem").filter({ hasText: "planted-check" });
    await expect(own).toContainText("Not approved, so it does not run");
  });

  test("a hook that nobody has approved names the command that approves it, and has no button", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const own = page.getByRole("listitem").filter({ hasText: "planted-check" });
    await expect(own).toContainText("To read it and approve it, type this in the terminal:");
    await expect(own.locator("code").last()).toHaveText(
      `${BRAND.command} hooks approve planted-check`,
    );
    // The only button copies the command.
    await expect(own.getByRole("button")).toHaveText([/^Copy/]);
  });

  test("a secret in a hook never reaches the page", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("listitem").filter({ hasText: "planted-check" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(SECRET);
  });

  test("says that the page starts nothing, and of a hook that never ran that it has not run lately", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByText("This page starts no hook.")).toBeVisible();
    const own = page.getByRole("listitem").filter({ hasText: "planted-check" });
    await expect(own).toContainText("It has not run lately.");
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
          page.getByRole("heading", { level: 1, name: /^(?:Hooks|Έλεγχοι \(hooks\))$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-hooks-${size}-${theme}-${language}`, true);
      });
});

test.describe("hooks, switched on", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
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
    // Approved as it is, then changed: an approved hook whose text has changed waits for its approval again (blocked).
    const approved = await stage.shop.cli(["hooks", "approve", "planted-check", "--yes"]);
    if (approved.exit !== 0) throw new Error(approved.screen);
    writeFileSync(
      join(folder, "hook.json"),
      JSON.stringify({
        hook_id: "planted-check",
        event: "PreToolUse",
        priority: 50,
        security: false,
        timeout_ms: 3000,
        command: ["node", "check.mjs"],
      }),
    );
    const said = await stage.shop.cli(["flags", "set", "hooks.enabled", "on"]);
    if (said.exit !== 0) throw new Error(said.screen);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("a hook that has changed since its approval says that it is stopped and why, and how to approve it again", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/settings/hooks`, await web.anotherCode());
    const changed = page.getByRole("listitem").filter({ hasText: "planted-check" });
    await expect(changed).toContainText("Approved before, and stopped now");
    await expect(changed).toContainText("its files have changed since the owner approved them");
    // The program's name is the brand's command, which the server gives in its session answer (packages/cli/src/web/ports.ts).
    await expect(
      page.getByRole("main").locator("code").filter({ hasText: "hooks approve planted-check" }),
    ).toHaveText(`${BRAND.command} hooks approve planted-check`);
  });
});

/** What the hook answers, by what stands in the task. */
const ANSWERS = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  if (input.includes("ΣΠΑΕΙ")) process.exit(3);
  const [action, reason] = input.includes("ΑΠΑΓΟΡΕΥΕΤΑΙ")
    ? ["deny", "Όχι αυτό.\\nΔεύτερη γραμμή.\\nΤρίτη γραμμή.\\nΤέταρτη γραμμή."]
    : ["allow", "Nothing here is protected."];
  process.stdout.write(JSON.stringify({ action, reason }));
});
`;

test.describe("hooks, after some tasks", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    const folder = join(stage.shop.at.home, "hooks", "hears-tasks");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "check.mjs"), ANSWERS);
    writeFileSync(
      join(folder, "hook.json"),
      JSON.stringify({
        ...{ hook_id: "hears-tasks", event: "UserPromptSubmit", priority: 50, security: true },
        ...{ timeout_ms: 20_000, command: ["node", "check.mjs"] },
      }),
    );
    // Its yes switches the hooks on as well.
    const approved = await stage.shop.cli(["hooks", "approve", "hears-tasks", "--yes"]);
    if (approved.exit !== 0) throw new Error(approved.screen);
    for (const goal of ["Τι είναι αυτό;", "Τι ΣΠΑΕΙ εδώ;", "Κάνε κάτι που ΑΠΑΓΟΡΕΥΕΤΑΙ"]) {
      await stage.shop.modelSays([says(text("Ένα αρχείο."))]);
      await stage.shop.cli(["run", goal]);
    }
    // A run of another hook whose words the kernel has taken away after their time.
    const { system } = stage.shop.at;
    const { runs } = await system.call("run.list", { limit: 1 });
    await system.call("ledger.write_span", {
      ...{ trace_id: runs[0]?.run_id ?? "", name: "harness.hook.exec", status: "OK" },
      ...{ start_ns: 0, end_ns: 1_000_000, events: [] },
      attributes: {
        ...{ hook_id: "protected-path", hook_status: "ok", decision: "allow", verdict: "allow" },
        said_sha256: "0".repeat(64),
      },
    });
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/hooks`, await web.anotherCode());
    await settled(page);
  };

  test("each run of a hook has its end, its time and its first lines, and leads to its run", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const lately = page.getByRole("list", { name: "What hears-tasks said lately" });
    const [refused, broke, allowed] = await lately.getByRole("listitem").all();
    if (refused === undefined || broke === undefined || allowed === undefined)
      throw new Error("three runs of the hook are missing");
    await expect(refused).toContainText("Stopped it.");
    // The first three lines, in the language in which they were said.
    await expect(refused.locator('[lang="el"]')).toHaveText(
      "Όχι αυτό.\nΔεύτερη γραμμή.\nΤρίτη γραμμή. …",
      { useInnerText: true },
    );
    // A security check that breaks stops the step, and it has said nothing.
    await expect(broke).toContainText("Broke off without an answer. So the step was stopped.");
    await expect(broke.locator("[lang]")).toHaveCount(0);
    await expect(allowed).toContainText("Let it go on.");
    await expect(allowed.locator('[lang="en"]')).toHaveText("Nothing here is protected.");
    const gone = page.getByRole("list", { name: "What protected-path said lately" });
    await expect(gone).toContainText("Its words are not kept any more.");
    await refused.getByRole("link").click();
    await expect(page).toHaveURL(/\/history\/run\/run-/);
    await expect(page.getByText("ΑΠΑΓΟΡΕΥΕΤΑΙ").first()).toBeVisible();
  });

  test("two runs of a hook that ended in the same moment stay two when a newer one comes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const run = (at: string, said: string) => ({
      ...{ at, said, run_id: "run-one", status: "ok", decision: "allow", verdict: "allow" },
      is_cut: false,
    });
    const same = "2026-12-30T10:00:00.000Z";
    let lately = [run(same, "the first call"), run(same, "the second call")];
    await page.route(/\/api\/v1\/hooks$/, async (route) => {
      const answer = await (await route.fetch()).json();
      for (const hook of answer.data.hooks) hook.lately = lately;
      await route.fulfill({ json: answer });
    });
    await open(page);
    const rows = page
      .getByRole("list", { name: "What hears-tasks said lately" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(2);
    lately = [run("2026-12-30T10:00:05.000Z", "a newer one"), ...lately];
    // An answer is new for a second. After that the page reads again when somebody comes back to its window.
    await page.waitForTimeout(1_100);
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(rows.filter({ hasText: "a newer one" })).toBeVisible();
    await expect(rows).toHaveText([/a newer one$/, /the first call$/, /the second call$/]);
  });

  test("the ends stand in Greek on the Greek page, and what the hook said stays as it is", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page);
    const lately = page.getByRole("list", { name: "Τι είπε τελευταία ο έλεγχος hears-tasks" });
    await expect(lately).toContainText("Το σταμάτησε.");
    await expect(lately).toContainText("Σταμάτησε χωρίς απάντηση. Γι' αυτό το βήμα δεν έγινε.");
    await expect(lately).toContainText("Το άφησε να συνεχίσει.");
    await expect(lately).toContainText("Nothing here is protected.");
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
      test(`what they said stands at ${width} pixels, ${theme}, ${language}`, async ({
        page,
        context,
      }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        await open(page);
        await expect(page.getByText("Nothing here is protected.").first()).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-hooks-said-${size}-${theme}-${language}`, true);
      });
});
