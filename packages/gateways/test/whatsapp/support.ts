/** Helpers of the WhatsApp tests: the switch as the owner turns it, and the folder of the plugin. A real kernel is used everywhere. */

import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { WHATSAPP_FLAG } from "../../src/whatsapp/loader.ts";

/** Turns the WhatsApp channel on or off over a connection of the owner, as the owner does it. */
export async function setWhatsApp(owner: KernelClient, on: boolean): Promise<void> {
  await owner.call("flags.set", {
    flag_id: WHATSAPP_FLAG.flag_id,
    model_id: "*",
    value: { kind: "switch", value: on },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
}

/** The only folder that the plugin may keep anything in (plan §13: `$APP_HOME/gateways/whatsapp/`). */
export const pluginFolder = (appHome: string): string => join(appHome, "gateways", "whatsapp");
