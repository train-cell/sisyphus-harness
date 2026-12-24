/** `bench hardware`: what this computer can do, and how much may work at the same time (plan Appendix J1, decision D21). */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { BRAND, type KernelClient, validate } from "@harness/protocol";
import { limitsOf, type Reason } from "../bench/hardware/limits.ts";
import { FULL, measure, type Pace, thisMachine } from "../bench/hardware/measure.ts";
import {
  type HardwareProfile,
  type Look,
  nothing,
  readingOf,
  type Unit,
} from "../bench/hardware/numbers.ts";
import { waitForRoom } from "../bench/hardware/wait.ts";
import { profileText } from "../bench/hardware/words.ts";
import { anotherWorks, Workshop } from "../bench/hardware/workshop.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { kernelBinary } from "../kernel.ts";
import { duration } from "../show/look.ts";
import { VERSION } from "../version.ts";

const machineNow = async (system: KernelClient) =>
  (await system.call("kernel.resource_status", {})).machine;
type Now = Awaited<ReturnType<typeof machineNow>>;

export const hardwareBench = (pace: Pace): Command => ({
  name: "bench hardware",
  places: [],
  options: { now: { type: "boolean" } },
  summary: "measure this computer, and how much may work on it at once",
  help: `Takes less than a minute. It needs no network, asks no model server, and works in a private folder that goes with it: at most
2 GB of memory and 1 GB of disk. The result stays on this computer, without its name or yours. Ctrl-C stops it.

  --now   do not wait until runs, other programs or the battery leave room

Only one measurement works at a time. A second one says so and stops.

Measure again after a new version of the system. ${BRAND.command} doctor shows the result and its age.`,
  run: (invocation) => bench(invocation, pace),
});

export const benchHardware: Command = hardwareBench(FULL);

async function bench(invocation: Invocation, pace: Pace): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const signal = io.interrupted;
  const machine = thisMachine();
  const system = await kernel.system();
  const say = (text: string) => output.note(text);
  const room = async (isOwnWork: boolean): Promise<void> => {
    if (given.options.now === true) return;
    const ask = async () => (await machineNow(system)).background_waits_for;
    await waitForRoom({ ask, say, signal, isOwnWork });
  };
  await alone(system);
  await room(false);
  const began = performance.now();
  const before = await machineNow(system);
  const workshop = Workshop.open(io.env);
  let looks: Look[];
  try {
    const binary = kernelBinary(io.env);
    const between = () => room(true);
    looks = await measure({ workshop, machine, binary, pace, signal, say, room: between });
  } finally {
    await workshop.close();
  }
  const after = await machineNow(system);
  looks.push(...aroundLooks(before, after));
  const profile = profileOf(machine, looks, before, after);
  await system.call("ability.record_hardware", { ...profile, command_id: randomUUID() });
  say(`Measured in ${duration(performance.now() - began)}.`);
  output.result(profile, () => profileText(profile, look));
  return EXIT.success;
}

/** Only one measurement at a time. The kernel holds the lock for this connection, so it is free again however this program ends. */
export async function alone(system: Pick<KernelClient, "call">): Promise<void> {
  try {
    await system.call("guards.acquire_lock", {
      locks: [{ kind: "resource", name: "bench hardware" }],
      owner: "bench hardware",
      // One that has just ended is no other one.
      wait_ms: 1_000,
    });
  } catch (error) {
    throw codeOf(error) === "ERR_LOCKED" ? anotherWorks() : error;
  }
}

/** What says how far the numbers can be believed: a computer that was busy or short of memory, or one that ran on its battery. */
function aroundLooks(before: Now, after: Now): Look[] {
  const one = (id: string, unit: Unit, value: number | null, what: string): Look =>
    value === null
      ? nothing(id, unit, `the system does not say ${what}`)
      : readingOf(id, unit, [value]);
  const looks = [
    one("memory_free", "percent", before.memory_free_percent, "how much memory is free"),
    one("load_before", "count", before.load_per_core, "how busy the processor is"),
  ];
  if (before.power === "none") return looks;
  const full = "how full the battery is";
  return [
    ...looks,
    one("battery_before", "percent", before.battery_percent, full),
    one("battery_after", "percent", after.battery_percent, full),
  ];
}

function profileOf(
  machine: HardwareProfile["machine"],
  looks: readonly Look[],
  before: Now,
  after: Now,
): HardwareProfile {
  const readings = looks.map(({ reading }) => reading);
  const heat = { before: before.heat, after: after.heat };
  const { limits, reasons } = limitsOf(machine, readings, heat);
  const gaps = looks.flatMap(({ reading, why }): Reason[] =>
    why === null ? [] : [{ limit: null, reading_id: reading.reading_id, text: why }],
  );
  const profile: HardwareProfile = {
    format: "hardware_profile/1",
    machine,
    measured_utc: new Date().toISOString(),
    harness_version: VERSION,
    readings,
    limits,
    reasons: [...reasons, ...gaps],
    heat_before: heat.before,
    heat_after: heat.after,
    power: after.power,
  };
  const wrong = validate("HardwareProfile", profile);
  if (wrong !== null) throw wrong;
  return profile;
}
