/**
 * The folder of the WhatsApp channel on this computer (plan §13, H14): `$APP_HOME/gateways/whatsapp`, and nothing outside it is ever removed
 * by the channel's `remove`.
 */
import { existsSync, rmSync } from "node:fs";
import { pluginFolder } from "./paths.ts";

/** Takes the folder of the plugin away, and nothing else. False when there was no folder. */
export function removePluginFolder(appHome: string): boolean {
  const folder = pluginFolder(appHome);
  if (!existsSync(folder)) return false;
  rmSync(folder, { recursive: true, force: true });
  return true;
}
