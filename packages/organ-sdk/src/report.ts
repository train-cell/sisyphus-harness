/**
 * What the kit says about a plugin folder, for a person and for the kernel. The receipt that the gate believes is written by the kernel
 * alone (`promotion.check_part`, decision D50): it starts the kit itself, on a version from its own store.
 */
import { type Check, type Conformance, checkPlugin } from "./check.ts";
import { OrganError } from "./errors.ts";
import { loadSource, type Plugin } from "./plugin.ts";

/** A folder that nobody can read as a plugin has only the one check that says why. */
export type Report = Conformance | Unreadable;

export interface Unreadable {
  readonly checks: readonly [Check];
  readonly passed: false;
}

/** Runs every check on the folder. `scratch` is a folder for the kit alone, and `kernelBinary` the kernel that it starts in there. */
export async function reportOn(
  folder: string,
  scratch: string,
  kernelBinary?: string,
): Promise<Report> {
  let plugin: Plugin;
  try {
    plugin = loadSource(folder);
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    return {
      checks: [{ id: "manifest", ok: false, code: error.code, detail: error.message }],
      passed: false,
    };
  }
  return checkPlugin(plugin, {
    scratch,
    ...(kernelBinary === undefined ? {} : { kernelBinary }),
  });
}
