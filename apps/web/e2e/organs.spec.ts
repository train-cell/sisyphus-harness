/**
 * Interface plugins in the Studio (plan H3 `surface`, H15 "Studio modules"): the real page, built once more with two plugins in it, over the real
 * server and the real kernel. stands in: the command line around the server, which this test does not need.
 */
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { ALL } from "../../../packages/bff/test/support/web.ts";
import { expect, fitsIn, isAccessible, signIn, test } from "./support/pages.ts";

const FOLDER = fileURLToPath(new URL("../../../.cache/check/page-with-plugins", import.meta.url));
let lab: Lab;
let server: WebServer;
let runs = 0;

test.beforeAll(async () => {
  await build({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "warn",
    build: { outDir: FOLDER, emptyOutDir: true },
    plugins: [
      {
        name: "plugins-of-the-test",
        enforce: "pre",
        transform: (code, id) =>
          id.endsWith("/src/app/organs.ts")
            ? code.replace('"../organs/*/pages.ts"', '"../../e2e/fixtures/organs/*/pages.ts"')
            : null,
      },
    ],
  });
  lab = await Lab.open();
  await lab.run("run-under-the-sun");
  runs = (await lab.at.system.call("run.list", { limit: 5 })).runs.length;
  server = await lab.serve({ page: await readPage(FOLDER) });
});
test.afterAll(async () => {
  await lab.close();
  await rm(FOLDER, { recursive: true, force: true });
});

const signsIn = (page: Parameters<typeof signIn>[0], path: string) =>
  signIn(page, `${server.origin}${path}`, server.code(ALL));

test("a page of a plugin stands at the side, in the palette and behind its address, and reads what the others read", async ({
  page,
}) => {
  await signsIn(page, "/");
  // The area opens its first page, which is one of our own. The page of the plugin stands below it, in the same list.
  await page.getByRole("link", { name: "Learn" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Weather" }).click();
  await expect(page).toHaveURL(`${server.origin}/organs/weather`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Weather");
  await expect(page.getByText(`Sunny over ${runs} runs`)).toBeVisible();
  await isAccessible(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await fitsIn(page);

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("Καιρός");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${server.origin}/organs/weather`);
  await page.goto(`${server.origin}/organs/weather/athens`);
  await expect(page.getByText("Place: athens")).toBeVisible();
});

test("a plugin with a mistake stops its own page only", async ({ page, complaints }) => {
  await signsIn(page, "/organs/wrong");
  await expect(page.getByRole("alert")).toBeVisible();
  // The browser tells of the mistake too, and that is right.
  expect(complaints.join("\n")).toContain("the plugin has a mistake");
  complaints.length = 0;
  await page.getByRole("link", { name: "Weather" }).click();
  await expect(page.getByText(`Sunny over ${runs} runs`)).toBeVisible();
});
