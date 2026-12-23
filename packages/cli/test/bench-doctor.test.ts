/** The line of `doctor` about the measured ability of this computer (plan Appendix J1). */
import { availableParallelism, release, totalmem } from "node:os";
import type { HardwareAnswer } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import type { HardwareProfile } from "../src/bench/hardware/numbers.ts";
import { measuredText } from "../src/doctor/measured.ts";
import { cli } from "./support/terminal.ts";

const DAY = 24 * 60 * 60;
const NAMES = ["runs", "sandboxes", "test_jobs", "cron_jobs", "local_model_bytes"] as const;

function profileAt(measuredUtc: string): HardwareProfile {
  return {
    format: "hardware_profile/1",
    machine: {
      os: process.platform === "darwin" ? "macos" : "linux",
      os_version: release(),
      arch: process.arch === "arm64" ? "arm64" : "x64",
      cores: availableParallelism(),
      memory_bytes: totalmem(),
    },
    measured_utc: measuredUtc,
    harness_version: "0.1.0",
    readings: [{ reading_id: "sandboxes_at_once", value: 1, unit: "count", spread: null }],
    limits: { runs: 1, sandboxes: 1, test_jobs: 1, cron_jobs: 1, local_model_bytes: null },
    reasons: NAMES.map((limit) => ({ limit, reading_id: null, text: "Μια δοκιμή." })),
    heat_before: null,
    heat_after: null,
    power: "none",
  };
}

const answer = (age: number, changed: string[] = []): HardwareAnswer => ({
  newest: {
    profile: profileAt("2026-12-23T10:00:00.000Z"),
    recorded_at: "2026-12-23T10:00:01.000Z",
    age_seconds: age,
    changed,
  },
  at_once: {
    basis: changed.length === 0 ? "measured" : "careful",
    runs: 6,
    sandboxes: 12,
    test_jobs: 1,
    cron_jobs: 0,
  },
});
const COMMAND = /bench hardware$/;

describe("what the doctor says about the measurement", () => {
  it.each([
    ["a minute ago", 60, "today"],
    ["yesterday", DAY, "1 day ago"],
    ["last month", 30 * DAY, "30 days ago"],
  ])("measured %s", (_name, age, words) => {
    const said = measuredText(answer(age));
    expect(said).toEqual({ state: "ok", says: expect.stringContaining(words) });
    // What the profile allows, and not what there is room for at this moment.
    expect(said.says).toContain("1 run, 1 command, 1 test or build and 1 scheduled job at once");
  });

  it("nobody measured: it says so, and with which command to begin", () => {
    const { at_once } = answer(0, ["cores"]);
    const said = measuredText({ newest: null, at_once });
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toMatch(/^not measured.*careful/);
  });

  it.each([
    ["a new version of the system", ["os_version"], /new version of the system/],
    ["another computer", ["cores", "memory_bytes"], /another computer/],
    ["another computer with another system", ["os_version", "arch"], /another computer/],
  ])("%s: the old measurement does not count", (_name, changed, words) => {
    const said = measuredText(answer(DAY, changed));
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toMatch(words);
    expect(said.says).toMatch(/careful/);
  });

  it("a much older measurement still counts, and a new one is suggested", () => {
    const said = measuredText(answer(200 * DAY));
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toContain("200 days ago");
  });
});

describe("doctor", () => {
  let at: KernelHome;
  beforeAll(async () => {
    at = await kernelHome();
  });
  afterAll(async () => {
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
    await removeHomes();
    removeFolders();
  });

  const line = async (appHome: string) => {
    const { PATH = "" } = process.env;
    const env = { PATH, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() };
    const said = await cli(["doctor", "--no-servers", "--json"], { env });
    const { checks } = said.json() as { checks: { id: string; state: string; says: string }[] };
    return { exit: said.exit, found: checks.find(({ id }) => id === "measured") };
  };

  it("has the line before the first run, before a measurement and after it", async () => {
    const none = await line(folderWith({}));
    expect([none.exit, none.found?.state]).toEqual([0, "limited"]);
    expect((await line(at.home)).found?.says).toMatch(/^not measured/);
    await at.system.call("ability.record_hardware", profileAt(new Date().toISOString()));
    const { exit, found } = await line(at.home);
    expect([exit, found?.state]).toEqual([0, "ok"]);
    expect(found?.says).toContain("measured today");
  });
});
