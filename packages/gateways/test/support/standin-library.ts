/**
 * The stand-in of the WhatsApp library, put where the program looks for the library: in the library folder of a home (plan §13, H14 P4). The
 * copy is of the fixed file `whatsapp-standin.mjs`. Next to it the test writes the address of its own server, and a package file that names the
 * package as the library does. stands in: the WhatsApp library, which only the owner may connect; nothing here reaches WhatsApp.
 */
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryDirOf, libraryFolderOf } from "../../src/whatsapp/loader.ts";

const FIXED = fileURLToPath(new URL("./whatsapp-standin.mjs", import.meta.url));

/** The version that the stand-in names itself with: it is not a version of the library. */
export const STANDIN_VERSION = "0.0.0-standin";

/** Puts the stand-in into the library folder of `appHome`, pointed at `server`, and returns the folder of the package. */
export function installStandIn(appHome: string, server: string): string {
  const library = libraryFolderOf(appHome);
  mkdirSync(library, { recursive: true, mode: 0o700 });
  chmodSync(library, 0o700);
  const dir = libraryDirOf(appHome);
  mkdirSync(dir, { recursive: true });
  copyFileSync(FIXED, join(dir, "index.mjs"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "baileys",
      version: STANDIN_VERSION,
      type: "module",
      main: "index.mjs",
    }),
  );
  writeFileSync(join(dir, "standin.json"), JSON.stringify({ server }));
  return dir;
}

/**
 * The credentials of a device that is paired, as the library leaves them after a scanned code: `account` is there, and `registered` is not set,
 * because the library sets it for a phone number only (lib/Utils/validate-connection.js:189, lib/Socket/messages-recv.js:1607).
 */
export const pairedCredentials = (number: string) => ({
  registered: false,
  me: { id: `${number}:1@s.whatsapp.net` },
  account: { details: "c3RhbmQtaW4=" },
});
