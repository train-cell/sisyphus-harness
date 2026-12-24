/**
 * The WhatsApp library (plan §13: Baileys, an unofficial client). It is not in this repository, and nothing installs it. It is loaded only when
 * the owner has switched the channel on, and then only if it is there. Without it the owner is told what to install, by hand.
 */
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
