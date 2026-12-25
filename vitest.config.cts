// CommonJS, because Vite loads such a file from memory. A module it writes into `node_modules/.vite-temp` first, and nobody may write
// there in a run of the harness on this checkout: the kernel starts programs that load from `node_modules` (decision D55).
const { join }: typeof import("node:path") = require("node:path");
const { defineConfig }: typeof import("vitest/config") = require("vitest/config");

module.exports = defineConfig({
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
    setupFiles: [join(__dirname, "packages/testkit/src/egress/vitest-setup.ts")],
    env: { TZ: "UTC", NO_COLOR: "1", FORCE_COLOR: "0", APP_GATEWAY_MODE: "mock" },
  },
});
