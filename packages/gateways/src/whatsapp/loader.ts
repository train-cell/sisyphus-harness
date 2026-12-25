/**
 * The WhatsApp library (plan §13: Baileys, an unofficial client). It is not in this repository, and nothing installs it. It is loaded only when
 * the owner has switched the channel on, and then only if it is there. Without it the owner is told what to install, by hand.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { isOn } from "../core/switch.ts";

/** The switch of the channel: a flag of the kernel that only the owner can turn. A flag without a row is off. */
export const WHATSAPP_FLAG = { flag_id: "gateway.whatsapp" } as const;

/** The package that speaks the WhatsApp Web protocol. Its version, licence and install scripts are checked by the owner before a real use. */
export const SOCKET_LIBRARY = "baileys";

/**
 * What is loaded as the library: the package by its name, or, for the tests of this repository, the module file that
 * `APP_WHATSAPP_LIBRARY_MODULE` names by an absolute path. The owner's install does not set it.
 */
export function libraryModuleOf(env: Readonly<Record<string, string | undefined>>): string {
  const path = env.APP_WHATSAPP_LIBRARY_MODULE;
  if (path === undefined || path === "") return SOCKET_LIBRARY;
  if (!isAbsolute(path))
    throw new GatewayError(
      "ERR_WHATSAPP_LIBRARY_PATH",
      "APP_WHATSAPP_LIBRARY_MODULE must be an absolute path to the module",
    );
  return pathToFileURL(path).href;
}

/** Loads the library, and only when the switch is on. Any other error is passed on as it is. */
export async function loadSocketLibrary(
  kernel: KernelClient,
  specifier: string = SOCKET_LIBRARY,
): Promise<unknown> {
  if (!(await isOn(kernel, WHATSAPP_FLAG)))
    throw new GatewayError("ERR_WHATSAPP_OFF", "the WhatsApp channel is off");
  try {
    return await import(specifier);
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
