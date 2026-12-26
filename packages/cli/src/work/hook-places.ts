/** Where hooks lie: the ones that come with the program, then the ones of the person, then the ones that the store has live. Only what the owner has approved runs. */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { KernelClient } from "@harness/protocol";
import { writeLiveHooks } from "../parts/live-hooks.ts";

const WITH_THE_PROGRAM = resolve(fileURLToPath(import.meta.url), "../../../../../defaults/hooks");

export const hookFolders = (appHome: string): readonly string[] => [
  WITH_THE_PROGRAM,
  join(appHome, "hooks"),
];

/**
 * The same folders, and the live hooks of the store written into one more of them. Without a home nothing has ever been made live, so
 * nothing is written and no kernel is started for a command that only looks.
 */
export async function hookFoldersLive(
  kernel: { readonly hasHome: boolean; system(): Promise<KernelClient> },
  appHome: string,
): Promise<readonly string[]> {
  if (!kernel.hasHome) return hookFolders(appHome);
  const live = await writeLiveHooks(await kernel.system(), appHome, hookFolders(appHome));
  return [...hookFolders(appHome), ...live];
}
