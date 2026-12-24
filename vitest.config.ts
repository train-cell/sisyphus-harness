import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.worktrees/**", "**/.cache/**"],
    // Only a net under tests that hang. A test waits for its event, and on a busy machine that takes long.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // The same for a test that asks again and again until something has happened. One second is too short beside a full check.
    expect: { poll: { timeout: 60_000 } },
    pool: "forks",
    // Every test file runs under the egress guard, and only the mock gateway may be selected (plan §13).
    setupFiles: [
      fileURLToPath(new URL("./packages/testkit/src/egress/vitest-setup.ts", import.meta.url)),
    ],
    env: { TZ: "UTC", NO_COLOR: "1", FORCE_COLOR: "0", APP_GATEWAY_MODE: "mock" },
  },
});
