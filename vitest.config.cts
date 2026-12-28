// CommonJS, because Vite loads such a file from memory. A module it writes into `node_modules/.vite-temp` first, and nobody may write
// there in a run of the harness on this checkout: the kernel starts programs that load from `node_modules` (decision D55).
const { join }: typeof import("node:path") = require("node:path");
const { defineConfig }: typeof import("vitest/config") = require("vitest/config");

// Only a net under tests that hang. A test waits for its event, and on a busy machine that takes long. Behind the wall of the judge
// (`python/harness_eval/core/wall.py`) many tests cannot work at all, and there they should not wait for so long.
const LIMIT_MS = Number(process.env["HARNESS_TEST_LIMIT_MS"] ?? 180_000);

module.exports = defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.worktrees/**", "**/.cache/**"],
    testTimeout: LIMIT_MS,
    hookTimeout: LIMIT_MS,
    // The same for a test that asks again and again until something has happened. One second is too short beside a full check.
    expect: { poll: { timeout: 60_000 } },
    pool: "forks",
    // Every test file runs under the egress guard, and only the mock gateway may be selected (plan §13).
    setupFiles: [join(__dirname, "packages/testkit/src/egress/vitest-setup.ts")],
    env: {
      ...{ TZ: "UTC", NO_COLOR: "1", FORCE_COLOR: "0", APP_GATEWAY_MODE: "mock" },
      // A program that a test starts without a word about its home would work in that of the person. In this one nobody can make a file.
      APP_HOME: "/dev/null/this-test-has-named-no-home",
    },
  },
});
