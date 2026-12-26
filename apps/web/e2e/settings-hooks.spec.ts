/** Hooks (plan §12, H9, §14) through the real server and the real hook reader. The page lists the hooks of the product and of the person,
 * each with its state and the step at which it runs. It starts nothing and approves nothing: that stays with the terminal. */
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

  test("says that the page starts nothing, and what it cannot show yet", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByText("This page starts no hook.")).toBeVisible();
    await expect(
      page.getByText("What the hooks said lately cannot be shown here yet."),
    ).toBeVisible();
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
