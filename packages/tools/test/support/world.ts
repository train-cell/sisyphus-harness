/** What the tools have around them in a test: a real folder, the real kernel with a run, and the steps of the runtime. */
import type { TaskContract } from "@harness/runtime";
import type { Tool } from "../../src/tool.ts";
import {
  closeKernelWorlds,
  type KernelWorld,
  type KernelWorldOptions,
  kernelWorld,
} from "./kernel-world.ts";
import { dropFolders } from "./parts.ts";

export { contractFor, folderWith, read, toolOf } from "./parts.ts";

export type World = KernelWorld;

export interface WorldOptions extends KernelWorldOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly contract?: Partial<TaskContract>;
  readonly more?: readonly Tool[];
}

export async function world(options: WorldOptions = {}): Promise<World> {
  const { files = {}, contract = {}, ...rest } = options;
  const at = await kernelWorld(files, contract, rest);
  await at.begin();
  return at;
}

/** Ends every kernel of the test before its folders go away. */
export async function removeFolders(): Promise<void> {
  await closeKernelWorlds();
  dropFolders();
}
