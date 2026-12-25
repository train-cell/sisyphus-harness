/** The text of `host.mjs`, which starts a plugin. The words of the command have it whole, so the sandbox needs no other folder. */
import { readFileSync } from "node:fs";

export const HOST_SCRIPT = readFileSync(new URL("./host.mjs", import.meta.url), "utf8");
