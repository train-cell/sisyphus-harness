/** The line of `doctor` about the measured ability of this computer (plan Appendix J1). */
import { availableParallelism, release, totalmem } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { atOnceText } from "../src/bench/hardware/words.ts";
import { measuredText } from "../src/doctor/measured.ts";
import { cli } from "./support/terminal.ts";

const DAY = 24 * 60 * 60;
const NAMES = ["runs", "sandboxes", "test_jobs", "cron_jobs", "local_model_bytes"] as const;

function profileAt(measuredUtc: string, limit = 1): HardwareProfile {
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
    limits: {
      ...{ runs: limit, sandboxes: limit, test_jobs: limit, cron_jobs: limit },
      local_model_bytes: null,
    },
    reasons: NAMES.map((limit) => ({ limit, reading_id: null, text: "Μια δοκιμή." })),
    heat_before: null,
    heat_after: null,
    power: "none",
  };
}

const answer = (age: number | null, changed: string[] = []): HardwareAnswer => ({
  newest: {
    profile: profileAt("2026-12-23T10:00:00.000Z"),
    recorded_at: "2026-12-23T10:00:01.000Z",
    age_seconds: age,
    changed,
  },
  is_damaged: false,
  limits: { ...basisOf(changed), runs: 6, sandboxes: 12, test_jobs: 1, cron_jobs: 3 },
  at_once: { ...basisOf(changed), runs: 2, sandboxes: 4, test_jobs: 1, cron_jobs: 0 },
});
const basisOf = (changed: readonly string[]) =>
  ({ basis: changed.length === 0 ? "measured" : "careful" }) as const;
/** What the kernel keeps: not the numbers of the profile, and not what there is room for at this moment. */
const KEPT = "6 runs, 12 commands, 1 test or build and 3 scheduled jobs at once";
const COMMAND = /bench hardware$/;

describe("what the doctor says about the measurement", () => {
  it.each([
    ["a minute ago", 60, "today"],
    ["yesterday", DAY, "1 day ago"],
    ["last month", 30 * DAY, "30 days ago"],
  ])("measured %s", (_name, age, words) => {
    const said = measuredText(answer(age));
    expect(said).toEqual({
      state: "ok",
      key: "measured.ok",
      says: expect.stringContaining(words),
      // The same numbers and the same age for a page in another language.
      values: {
        at_once: { runs: 6, sandboxes: 12, test_jobs: 1, cron_jobs: 3 },
        days: Math.floor(age / DAY),
      },
    });
    expect(said.says).toContain(KEPT);
  });

  it("nobody measured: it says so, and with which command to begin", () => {
    const said = measuredText({ ...answer(0, ["cores"]), newest: null });
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toMatch(/^not measured.*careful/);
    expect(said.says).toContain(KEPT);
  });

  it("a damaged one: it says that, and not that nobody measured", () => {
    const said = measuredText({ ...answer(0, ["cores"]), newest: null, is_damaged: true });
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toMatch(/^the measurement is damaged.*careful/);
    expect(said.says).toContain(KEPT);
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
    expect(said.says).toContain(KEPT);
  });

  it("the clock went back: nobody knows the age, and it does not say today", () => {
    const said = measuredText(answer(null));
    expect(said).toMatchObject({ state: "limited", next: expect.stringMatching(COMMAND) });
    expect(said.says).toContain(KEPT);
    expect(said.says).toMatch(/clock/);
    expect(said.says).not.toMatch(/today|ago/);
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

  it("shows the limits that the kernel keeps, and not those of a profile that says too much", async () => {
    const now = new Date().toISOString();
    await at.system.call("ability.record_hardware", profileAt(now, 4000));
    const { limits } = await at.owner.call("ability.hardware", {});
    expect(limits.runs).toBeLessThanOrEqual(2 * availableParallelism());
    const { found } = await line(at.home);
    expect(found?.says).toContain(`${atOnceText(limits)} at once`);
    expect(found?.says).not.toMatch(/4,?000/);
  });

  /** The harness works with a damaged measurement, so nothing is missing, and doctor does not say that the program is not ready. */
  it("names a damaged measurement, and the program is still ready", async () => {
    await at.system.call("ability.record_hardware", profileAt(new Date().toISOString()));
    const ledger = new DatabaseSync(join(at.home, "state/ledger.sqlite"));
    ledger.exec("UPDATE hardware_profiles SET profile_json = substr(profile_json, 2)");
    ledger.close();
    const { exit, found } = await line(at.home);
    expect([exit, found?.state]).toEqual([0, "limited"]);
    expect(found?.says).toMatch(/damaged/);
  });
});
