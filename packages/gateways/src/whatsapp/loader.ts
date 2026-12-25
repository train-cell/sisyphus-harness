/**
 * The WhatsApp library (plan §13: Baileys, an unofficial client). It is not in this repository, and nothing installs it. It has one place, the
 * library folder of the plugin, which the owner fills by hand. It is loaded only when the owner has switched the channel on, and then only from
 * that place. Without it the owner is told where it goes and the command that puts it there.
 */
import { existsSync, lstatSync, readFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { isOn } from "../core/switch.ts";
import { pluginFolder } from "./paths.ts";

/** The switch of the channel: a flag of the kernel that only the owner can turn. A flag without a row is off. */
export const WHATSAPP_FLAG = { flag_id: "gateway.whatsapp" } as const;

/** The package that speaks the WhatsApp Web protocol. Its version, licence and install scripts are checked by the owner before a real use. */
export const SOCKET_LIBRARY = "baileys";

/** The version that was read and checked (Baileys 7.3.0, MIT; see docs/guides/WHATSAPP.md). The owner installs this one, by hand. */
export const SOCKET_VERSION = "7.3.0";

/** The one folder of the library: `$APP_HOME/gateways/whatsapp/library`, mode 0700, the owner's own. Nothing else is read for it. */
export const libraryFolderOf = (appHome: string): string => join(pluginFolder(appHome), "library");

/** The package folder in that place: `node_modules/baileys`. */
export const libraryDirOf = (appHome: string): string =>
  join(libraryFolderOf(appHome), "node_modules", SOCKET_LIBRARY);

/**
 * The command that the owner runs by hand: it makes the folder with mode 0700, and installs the version that was read, without the install
 * scripts of the package. This code never runs it; `setup` prints it.
 */
export function installCommandOf(appHome: string): string {
  const folder = quoted(libraryFolderOf(appHome));
  return `mkdir -m 700 -p ${folder} && npm install --prefix ${folder} --ignore-scripts ${SOCKET_LIBRARY}@${SOCKET_VERSION}`;
}

function quoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The status of a path that is not followed: null when nothing is there. */
function linkStatOf(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function refused(sentence: string): GatewayError {
  return new GatewayError("ERR_WHATSAPP_LIBRARY_PLACE", sentence);
}

/**
 * The file that the library is loaded from, or null when it is not installed in its place. A place that is not safe is refused in a sentence:
 * a link on the way, a part that is not a folder, a library folder that is not mode 0700 or not the owner's, or an entry that leaves the
 * package. Nothing is read through a link.
 */
export function libraryEntryOf(appHome: string): string | null {
  const library = libraryFolderOf(appHome);
  const dir = libraryDirOf(appHome);
  for (const folder of [
    join(appHome, "gateways"),
    pluginFolder(appHome),
    library,
    join(library, "node_modules"),
    dir,
  ]) {
    const stat = linkStatOf(folder);
    if (stat === null) return null;
    if (stat.isSymbolicLink())
      throw refused(
        `${folder} is a link: the library is read only from its own folder, with no link on the way`,
      );
    if (!stat.isDirectory()) throw refused(`${folder} is not a folder`);
  }
  const libraryStat = linkStatOf(library);
  if (libraryStat === null) return null;
  if ((libraryStat.mode & 0o777) !== 0o700 || libraryStat.uid !== process.getuid?.())
    throw refused(
      `the library folder ${library} must have mode 0700 and belong to you: set it with chmod 700 ${quoted(library)}`,
    );
  const packageFile = join(dir, "package.json");
  const packageStat = linkStatOf(packageFile);
  if (packageStat === null) return null;
  if (packageStat.isSymbolicLink() || !packageStat.isFile())
    throw refused(`${packageFile} is not a file`);
  let main: unknown;
  try {
    main = (JSON.parse(readFileSync(packageFile, "utf8")) as { main?: unknown }).main;
  } catch {
    // intentionally ignored: the sentence below says what is wrong, and the owner reinstalls the package.
    throw refused(`${packageFile} cannot be read: install the library again, by hand`);
  }
  const name = typeof main === "string" ? main : "index.js";
  const entry = resolve(dir, name);
  const rest = relative(dir, entry);
  if (rest === "" || rest === ".." || rest.startsWith(`..${sep}`) || isAbsolute(rest))
    throw refused(`the entry of the library leaves its folder: ${name}`);
  const file = linkStatOf(entry);
  if (file === null) return null;
  if (file.isSymbolicLink() || !file.isFile())
    throw refused(`the entry of the library is a link or not a file: ${entry}`);
  return entry;
}

/** The sentence that says the library is not in its place, with the place and the command that puts it there by hand. */
export function notInstalledOf(appHome: string, why = "is not installed"): GatewayError {
  return new GatewayError(
    "ERR_WHATSAPP_NOT_INSTALLED",
    `the WhatsApp library (${SOCKET_LIBRARY}) ${why} in ${libraryFolderOf(appHome)}. Install the version that was checked, by hand, with: ${installCommandOf(appHome)}`,
  );
}

/** Loads the library from its place, and only when the switch is on. Any other error is passed on as it is. */
export async function loadSocketLibrary(kernel: KernelClient, appHome: string): Promise<unknown> {
  if (!(await isOn(kernel, WHATSAPP_FLAG)))
    throw new GatewayError("ERR_WHATSAPP_OFF", "the WhatsApp channel is off");
  const entry = libraryEntryOf(appHome);
  if (entry === null) throw notInstalledOf(appHome);
  try {
    return await import(pathToFileURL(entry).href);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND")
      throw notInstalledOf(appHome, "is not complete: a package that it needs is missing");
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
