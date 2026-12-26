/** Privacy (plan §16.3, H13) through the real server. The page shows what may send something out of this computer: the three switches, the
 * address and the key name of each model provider, the tool servers, the table of what may use the network and the eight things that are off
 * in a new profile. It changes nothing. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

test.describe("privacy", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/privacy`, await web.anotherCode());
  };

  test("shows the three switches, and links to the overview where they are changed", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const switches = page.getByRole("region", { name: "Switches" });
    await expect(switches.getByText("Evolution")).toBeVisible();
    await expect(switches.getByText("Growth")).toBeVisible();
    await expect(switches.getByText("Automatic promotion")).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("link", { name: "Change them on the overview" }),
    ).toHaveAttribute("href", "/settings");
  });

  test("lists the eight things that are off in a new profile, and where each one stands", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const eight = page.getByRole("region", { name: "Eight things that are off in a new profile" });
    await expect(eight.getByText("Analytics")).toBeVisible();
    await expect(eight.getByText("Remote control")).toBeVisible();
    await expect(eight.getByText("Not built yet, so it cannot run").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /turn|change|switch/i })).toHaveCount(0);
  });

  test("the table of what may use the network names each part, and a new profile has none on now", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const table = page.getByRole("list", { name: "What may use the network" });
    await expect(table.getByText("Model providers")).toBeVisible();
    await expect(table.getByText("Radar of releases")).toBeVisible();
    await expect(page.getByText("No part of the harness may connect right now.")).toBeVisible();
    // The radar is on by its own switch: the row says so once the switch is on.
    const radar = table.locator("li", { hasText: "Radar of releases" });
    await expect(radar).toContainText("Off");
    const said = await stage.shop.cli(["flags", "set", "evolve.radar", "on"]);
    if (said.exit !== 0) throw new Error(said.screen);
    await page.reload();
    await settled(page);
    await expect(page.getByText("No part of the harness may connect right now.")).toHaveCount(0);
    await expect(
      page.getByRole("list", { name: "What may use the network" }).locator("li", {
        hasText: "Radar of releases",
      }),
    ).toContainText("Yes");
    const off = await stage.shop.cli(["flags", "set", "evolve.radar", "off"]);
    if (off.exit !== 0) throw new Error(off.screen);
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
          page.getByRole("heading", { level: 1, name: /^(?:Privacy|Απόρρητο)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-privacy-${size}-${theme}-${language}`, true);
      });
});
