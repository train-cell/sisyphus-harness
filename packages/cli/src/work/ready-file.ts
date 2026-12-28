/** `$APP_HOME/config/worktrees.json`: which command gets each new copy of a project ready. Who runs it: `copy-command.ts`. */
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { realAt } from "../look-at.ts";
import { ownSettings } from "../private-file.ts";

export const READY_FILE = "config/worktrees.json";
const MOST_BYTES = 64 << 10;

/** The command for the copies of the project in `root`, or null. */
export async function copyCommand(
  appHome: string,
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const found = await ownSettings(appHome, READY_FILE, MOST_BYTES);
  const here = await realAt(root);
  for (const [folder, command] of Object.entries(found ?? {})) {
    const whole = folder.replace(/^~(?=\/|$)/, () => env.HOME ?? homedir());
    if (!isAbsolute(whole))
      throw new UsageError(
        `${READY_FILE} cannot be read: "${oneLine(folder, 200)}" is no whole path of a project`,
      );
    if (typeof command !== "string" || command.trim() === "")
      throw new UsageError(
        `${READY_FILE} cannot be read: beside ${oneLine(folder, 200)} stands no command`,
      );
    if (resolve(whole) === resolve(root) || (await realAt(whole)) === here) return command.trim();
  }
  return null;
}
