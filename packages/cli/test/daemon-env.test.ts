/**
 * The program of the lasting daemon gets only the variables that it needs (plan part H, point 2d): a secret of the person's shell does not
 * pass to a program that runs for days. A pure rule, so that the test needs no process.
 */
import { describe, expect, it } from "vitest";
import { keptEnvironment } from "../src/daemon/spawn.ts";

describe("the environment of the lasting program", () => {
  it("passes the named variables only, and no secret or injected option of the shell", () => {
    const shell = {
      APP_HOME: "/homes/one",
      HARNESS_KERNEL_BIN: "/bin/harness-kernel",
      HOME: "/Users/someone",
      PATH: "/usr/bin:/bin",
      LANG: "el_GR.UTF-8",
      LC_ALL: "C.UTF-8",
      LC_CTYPE: "UTF-8",
      TZ: "Europe/Athens",
      TMPDIR: "/var/folders/tmp",
      ANTHROPIC_API_KEY: "sk-test-not-real",
      GITHUB_TOKEN: "ghp_test_not_real",
      WHATSAPP_PASSWORD: "test-only",
      NODE_OPTIONS: "--require /tmp/injected.cjs",
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: "http://127.0.0.1:9",
    };
    expect(Object.keys(keptEnvironment(shell)).sort()).toEqual([
      "APP_GATEWAY_MODE",
      "APP_HOME",
      "APP_WHATSAPP_MOCK_URL",
      "HARNESS_KERNEL_BIN",
      "HOME",
      "LANG",
      "LC_ALL",
      "LC_CTYPE",
      "PATH",
      "TMPDIR",
      "TZ",
    ]);
  });

  it("keeps the value of each variable as it was", () => {
    expect(keptEnvironment({ APP_HOME: "/homes/one", TZ: "Europe/Athens", SECRET: "x" })).toEqual({
      APP_HOME: "/homes/one",
      TZ: "Europe/Athens",
    });
  });
});
