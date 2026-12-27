/** How the messenger channel stands, in one word for the page of the phone. It looks at the switch and at the folder of the plugin, and opens nothing. */
import { join } from "node:path";
import type { ChannelState } from "@harness/bff/wire";
import { isOn } from "@harness/gateways";
import {
  connectionKeptAt,
  pairedSessionAt,
  pluginFolder,
  WHATSAPP_FLAG,
} from "@harness/gateways/whatsapp";
import type { KernelClient } from "@harness/protocol";

export async function channelStateOf(system: KernelClient, appHome: string): Promise<ChannelState> {
  if (!(await isOn(system, WHATSAPP_FLAG))) return "off";
  const folder = pluginFolder(appHome);
  if (!pairedSessionAt(join(folder, "session"))) return "not_paired";
  return connectionKeptAt(join(folder, "connection.json")) ? "connected" : "waiting";
}
