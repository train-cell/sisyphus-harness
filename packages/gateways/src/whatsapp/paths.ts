/**
 * The folder of the plugin (plan §13: `$APP_HOME/gateways/whatsapp/`, mode 0700). Everything the plugin keeps lives below it: the registry of
 * cards, the temporary voice files and the logs. No other path is opened by this code, and `inside` refuses one that leaves the folder.
 */
import { mkdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { GatewayError } from "../core/errors.ts";

const FOLDER_MODE = 0o700;

/** The one folder of the plugin under the home of the program. */
export const pluginFolder = (appHome: string): string => join(appHome, "gateways", "whatsapp");

/** Makes the folder and its temporary part, each with mode 0700. Existing folders keep what they have. */
export function ensurePluginFolder(appHome: string): string {
  const folder = pluginFolder(appHome);
  mkdirSync(join(appHome, "gateways"), { recursive: true, mode: FOLDER_MODE });
  mkdirSync(folder, { mode: FOLDER_MODE, recursive: true });
  mkdirSync(join(folder, "tmp"), { mode: FOLDER_MODE, recursive: true });
  return folder;
}

/** A path below the folder of the plugin. A name that leaves it, or is absolute, is refused. */
export function inside(appHome: string, name: string): string {
  const folder = pluginFolder(appHome);
  const path = resolve(folder, name);
  const rest = relative(folder, path);
  if (
    isAbsolute(name) ||
    rest === "" ||
    rest === ".." ||
    rest.startsWith(`..${sep}`) ||
    isAbsolute(rest)
  )
    throw new GatewayError(
      "ERR_PLUGIN_PATH",
      `${name} is not a path inside the folder of the plugin`,
    );
  return path;
}
