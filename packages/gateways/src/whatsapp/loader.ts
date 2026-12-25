/**
 * The WhatsApp library (plan §13: Baileys, an unofficial client). It is not in this repository, and nothing installs it. It is loaded only when
 * the owner has switched the channel on, and then only if it is there. Without it the owner is told what to install, by hand.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { isOn } from "../core/switch.ts";

/** The switch of the channel: a flag of the kernel that only the owner can turn. A flag without a row is off. */
export const WHATSAPP_FLAG = { flag_id: "gateway.whatsapp" } as const;

/** The package that speaks the WhatsApp Web protocol. Its version, licence and install scripts are checked by the owner before a real use. */
export const SOCKET_LIBRARY = "baileys";

/** Loads the library, and only when the switch is on. Any other error is passed on as it is. */
export async function loadSocketLibrary(kernel: KernelClient): Promise<unknown> {
  if (!(await isOn(kernel, WHATSAPP_FLAG)))
    throw new GatewayError("ERR_WHATSAPP_OFF", "the WhatsApp channel is off");
  try {
    return await import(SOCKET_LIBRARY);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND")
      throw new GatewayError(
        "ERR_WHATSAPP_NOT_INSTALLED",
        `the WhatsApp library (${SOCKET_LIBRARY}) is not installed; the owner installs the version that was checked, by hand`,
      );
    throw error;
  }
}

/**
 * The version of the package that holds `entry`, when that package is the library. Only the nearest package file is read, and only its name
 * and version: a file of another package gives no version.
 */
export function packageVersionAt(entry: string): string | null {
  let folder = dirname(entry);
  while (!existsSync(join(folder, "package.json"))) {
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
  try {
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    return pkg.name === SOCKET_LIBRARY && typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    // intentionally ignored: a package file that cannot be read gives no version.
    return null;
  }
}
