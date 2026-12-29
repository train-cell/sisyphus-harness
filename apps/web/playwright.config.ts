import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

/** The browser stays inside of the project, also when somebody starts the tests without `scripts/env.sh`. */
process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(
  new URL("../../.cache/playwright", import.meta.url),
);

/** As in `vitest.config.cts`: whatever is started without a word about its home finds none, and not that of the person. */
process.env.APP_HOME = "/dev/null/this-test-has-named-no-home";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../.cache/check/playwright",
  globalSetup: "./e2e/support/build.ts",
  // Each file has a kernel of its own. More of them at once make a busy computer slow, and nothing faster.
  workers: 2,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  forbidOnly: true,
  // A test that passes only the second time has found something.
  retries: 0,
  reporter: "line",
  use: {
    // Something that cannot be pressed is a finding of its own, and not the end of the time of the whole test.
    actionTimeout: 20_000,
    browserName: "chromium",
    headless: true,
    locale: "en-GB",
    timezoneId: "Europe/Athens",
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      // Every name is unknown, so the browser reaches nothing but this computer.
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    },
  },
});
