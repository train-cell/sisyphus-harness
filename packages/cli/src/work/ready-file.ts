/** `$APP_HOME/config/worktrees.json`: which command gets each new copy of a project ready. Who runs it: `copy-command.ts`. */
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { ownSettings } from "../private-file.ts";
import { folderNamed } from "./named-folder.ts";

export const READY_FILE = "config/worktrees.json";
const MOST_BYTES = 64 << 10;

/** The command for the copies of the project in `root`, or null. */
export async function copyCommand(
  appHome: string,
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const found = await ownSettings(appHome, READY_FILE, MOST_BYTES);
  const isHere = await folderNamed(root, env, READY_FILE);
  for (const [folder, command] of Object.entries(found ?? {})) {
    const isThis = await isHere(folder);
    if (typeof command !== "string" || command.trim() === "")
      throw new UsageError(
        `${READY_FILE} cannot be read: beside ${oneLine(folder, 200)} stands no command`,
      );
    if (isThis) return command.trim();
  }
  return null;
}
