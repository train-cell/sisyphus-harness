/** A kernel whose battery is a file of the test, in the form of Linux. It keeps no computer awake: a script stands in for the program that does. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";

/** stands in: `caffeinate`, by the script of the kernel's own tests, because a real one would change how this computer sleeps. */
const KEEPS_AWAKE = resolve(
  import.meta.dirname,
  "../../../../crates/harness-kernel/tests/common/keeps-awake.sh",
);

export async function homeWithBattery(): Promise<{ at: KernelHome; env: Record<string, string> }> {
  const before = process.env.HARNESS_KEEP_AWAKE;
  process.env.HARNESS_KEEP_AWAKE = KEEPS_AWAKE;
  try {
    const at = await kernelHome();
    return { at, env: { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() } };
  } finally {
    if (before === undefined) delete process.env.HARNESS_KEEP_AWAKE;
    else process.env.HARNESS_KEEP_AWAKE = before;
  }
}

/** Writes the battery. `null` is one that cannot be read. The kernel keeps a reading for a moment, so this waits until it has the new one. */
export async function batteryOf(at: KernelHome, percent: number | null): Promise<void> {
  const folder = join(`${at.home}-machine`, "sys/class/power_supply/BAT0");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "type"), "Battery\n");
  writeFileSync(join(folder, "status"), "Discharging\n");
  writeFileSync(join(folder, "capacity"), percent === null ? "?\n" : `${percent}\n`);
  for (const deadline = Date.now() + 20_000; ; ) {
    const { machine } = await at.system.call("kernel.resource_status", {});
    if (machine.battery_percent === percent && (percent !== null || machine.power === "unknown"))
      return;
    if (Date.now() > deadline) throw new Error(`the kernel does not read ${percent} %`);
    await new Promise((done) => setTimeout(done, 50));
  }
}
