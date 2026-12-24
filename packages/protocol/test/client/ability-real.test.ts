/**
 * The typed `ability.*` calls against the real kernel (plan Appendix J). The profile describes this computer as Node sees it,
 * and the kernel compares it with what it sees itself: a computer that looks different to the two could never be measured.
 */
import { availableParallelism, release, totalmem } from "node:os";
import { afterEach, describe, expect, it } from "vitest";

import { type ContractTypes, KernelClient } from "../../src/index.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";

type HardwareProfile = ContractTypes["HardwareProfile"];

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

function profileOf(limit: number): HardwareProfile {
  const names = ["runs", "sandboxes", "test_jobs", "cron_jobs", "local_model_bytes"] as const;
  return {
    format: "hardware_profile/1",
    machine: {
      os: process.platform === "darwin" ? "macos" : "linux",
      os_version: release(),
      arch: process.arch === "arm64" ? "arm64" : "x64",
      cores: availableParallelism(),
      memory_bytes: totalmem(),
    },
    measured_utc: new Date().toISOString(),
    harness_version: "0.1.0",
    readings: [{ reading_id: "sandboxes_at_once", value: 2, unit: "count", spread: null }],
    limits: {
      runs: limit,
      sandboxes: limit,
      test_jobs: limit,
      cron_jobs: limit,
      local_model_bytes: null,
    },
    reasons: names.map((name) => ({ limit: name, reading_id: null, text: "μια δοκιμή" })),
    heat_before: null,
    heat_after: null,
    power: "unknown",
  };
}

describe("the measured ability of this computer", () => {
  it("is null until somebody measures, and then the profile of this computer counts", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    const owner = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(system, owner);
    const before = await owner.call("ability.hardware", {});
    expect(before.newest).toBeNull();
    expect(before.at_once).toMatchObject({ basis: "careful" });
    const profile = profileOf(1);
    const kept = await system.call("ability.record_hardware", { ...profile, command_id: "cmd-1" });
    expect(kept.kept).toBe(1);
    const after = await owner.call("ability.hardware", {});
    expect(after.newest).toMatchObject({ profile, changed: [] });
    expect(after.newest?.age_seconds).toBeLessThan(60);
    expect(after.at_once).toMatchObject({ basis: "measured", runs: 1, sandboxes: 1, test_jobs: 1 });
  });

  it("of another computer is refused by the kernel, and a wrong one before it is sent", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(system);
    const other = profileOf(1);
    const machine = { ...other.machine, cores: other.machine.cores + 1 };
    await expect(
      system.call("ability.record_hardware", { ...other, machine }),
    ).rejects.toMatchObject({ code: "ERR_CONTRACT_RULE" });
    await expect(
      system.call("ability.record_hardware", { ...other, limits: { ...other.limits, runs: 0 } }),
    ).rejects.toMatchObject({ code: "ERR_SCHEMA_RANGE" });
  });
});

describe("the measured ability of a model", () => {
  const model = { provider_id: "local", model_id: "qwen:27b", version: "rev-1" };

  it("is level 0 with its reason and the rules until somebody measures", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    const owner = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(system, owner);
    for (const quantization of [undefined, null, "Q4"]) {
      const asked = { ...model, ...(quantization === undefined ? {} : { quantization }) };
      const answer = await owner.call("ability.level", asked);
      expect(answer).toMatchObject({ level: 0, reason: "not_measured", newest: null });
      expect(answer.rules?.small).toEqual(["small_change", "no_solution"]);
    }
    await expect(
      owner.call("ability.lower", { ...model, level: 0, reason: "όχι", command_id: "c-1" }),
    ).rejects.toMatchObject({ code: "ERR_CONTRACT_RULE" });
  });

  it("begins with a row, goes from exercise to exercise and ends with a receipt of the kernel", {
    timeout: 600_000,
  }, async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(system);
    const { suite, families } = await system.call("ability.exam_plan", {});
    const { rules } = await system.call("ability.level", model);
    expect(suite).toEqual(rules?.suite);
    expect(families.map(({ name }) => name).slice(0, 2)).toEqual(rules?.small);
    const exact: ContractTypes["AbilityModel"] = {
      ...{ ...model, provider_id: "local" as ContractTypes["Id"] },
      ...{ revision: "rev-1", quantization: null },
    };
    const { exam_id } = await system.call("ability.begin_exam", exact);
    expect(await system.call("ability.level", model)).toMatchObject({
      ...{ level: 0, reason: "unfinished", newest: null },
    });
    await expect(system.call("ability.begin_exam", exact)).rejects.toMatchObject({
      code: "ERR_ABILITY_BUSY",
    });
    const { exercise } = await system.call("ability.next_exercise", { exam_id });
    expect(exercise).toMatchObject({ task_family: "small_change", exercise: 0, counts: true });
    expect(exercise?.files.length).toBeGreaterThan(0);
    await expect(
      system.call("ability.judge", { exam_id, run_id: "run-nobody" }),
    ).rejects.toMatchObject({ code: "ERR_CONTRACT_RULE" });
    const speed = { ttft_ms: null, tokens_per_second: null, at_once: [] };
    await expect(system.call("ability.end_exam", { exam_id, speed })).rejects.toMatchObject({
      code: "ERR_CONTRACT_RULE",
    });
    const again = { task_family: "exact_edit", exercise: 0 } as const;
    await expect(system.call("ability.next_exercise", { exam_id, again })).rejects.toMatchObject({
      code: "ERR_CONTRACT_RULE",
    });
  });
});
