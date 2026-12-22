import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.worktrees/**", "**/.cache/**"],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    pool: "forks",
    env: { TZ: "UTC", NO_COLOR: "1", FORCE_COLOR: "0" },
  },
});
