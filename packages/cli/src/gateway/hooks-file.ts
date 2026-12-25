/**
 * `$APP_HOME/config/webhooks.json`: who may knock at this computer, and what happens then (plan H9). It has the name of each secret and never
 * its value. Only the owner may write it, because whoever can change it chooses what a message from outside starts.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkHooks, GatewayError, type HookConfig } from "@harness/gateways";
import { ContractError, parseStrict } from "@harness/protocol";
import { writePrivate } from "../private-file.ts";

export const HOOKS_FILE = "config/webhooks.json";
const MOST_BYTES = 256 << 10;

export type Hooks = ReadonlyMap<string, HookConfig>;

const wrong = (why: string) => new GatewayError("ERR_HOOK_CONFIG", `${HOOKS_FILE}: ${why}`);

export async function readHooks(appHome: string): Promise<Hooks> {
  const place = join(appHome, HOOKS_FILE);
  let text: string;
  try {
    const found = await lstat(place);
    if (!found.isFile()) throw wrong("it is no regular file");
    if (found.uid !== process.getuid?.() || (found.mode & 0o022) !== 0)
      throw wrong("others can change it. Only you may");
    if (found.size > MOST_BYTES) throw wrong("it is too long");
    text = await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  try {
    const file = parseStrict(text, MOST_BYTES);
    if (file === null || typeof file !== "object" || Array.isArray(file))
      throw wrong("it is no object");
    const other = Object.keys(file).find((name) => name !== "hooks");
    if (other !== undefined) throw wrong("it has something beside the hooks");
    return checkHooks((file as { hooks?: unknown }).hooks ?? []);
  } catch (error) {
    if (error instanceof ContractError) throw wrong("it is no JSON, or it has a name twice");
    throw error;
  }
}

export const writeHooks = (appHome: string, hooks: Hooks): Promise<void> =>
  writePrivate(
    join(appHome, HOOKS_FILE),
    `${JSON.stringify({ hooks: [...checkHooks([...hooks.values()]).values()] }, null, 2)}\n`,
  );
