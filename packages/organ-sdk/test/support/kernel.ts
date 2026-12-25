/** A real kernel in a home of the test, and the folders of its plugins. Each test removes what it made. */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { removeHomes, stopKernelAt } from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";
import { newFolder } from "./folder.ts";

export async function openKernel(): Promise<KernelHome> {
  const at = await kernelHome();
  mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
  return at;
}

export async function closeKernel(at: KernelHome | undefined): Promise<void> {
  if (at === undefined) return;
  at.system.close();
  at.owner.close();
  await stopKernelAt(at.home);
  await at.kernel.exited;
  await removeHomes();
}

/** A folder for the project of a run, with its real path. */
export function projectFolder(): string {
  return realpathSync(newFolder());
}
