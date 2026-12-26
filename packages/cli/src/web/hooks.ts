/**
 * The hooks as the `hooks` command lists them, for the page's `site` port (plan §12): the hooks of the product and of the person, each with
 * its state, and whether hooks are switched on. Reading only: approving or withdrawing a hook stays with the command line.
 */

import type { SiteHooks } from "@harness/bff";
import { listHooks } from "@harness/hooks";
import { KernelClient } from "@harness/protocol";
import { EVERY_MODEL, HOOKS, storedFlags } from "../work/flags.ts";
import { hookFolders } from "../work/hook-places.ts";

/** The hooks of this app home and the switch, read from the kernel. The connection to the kernel is closed when the answer is known. */
export async function hooksOf(appHome: string): Promise<SiteHooks> {
  const listed = await listHooks({ appHome, folders: [...hookFolders(appHome)] });
  const system = await KernelClient.connect({ appHome, as: "system" });
  try {
    const row = (await storedFlags(system)).find(
      (found) => found.flag_id === HOOKS.flag_id && found.model_id === EVERY_MODEL,
    );
    return {
      is_on: row?.value.value === true,
      hooks: listed.map(({ hook_id, state, source, problem }) => ({
        hook_id,
        state,
        event: source?.manifest.event ?? null,
        security: source?.manifest.security ?? false,
        sha256: source?.sha256 ?? null,
        problem,
      })),
    };
  } finally {
    await system.close();
  }
}
