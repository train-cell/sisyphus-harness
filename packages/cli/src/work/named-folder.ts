/** The folder of a project as a person writes it into a settings file: with `~`, with a slash at its end, or by a link. */
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { realAt } from "../look-at.ts";

/** Says of each name whether it means `root`. `file` is where the names stand, for the person who has to correct one. */
export async function folderNamed(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  file: string,
): Promise<(name: string) => Promise<boolean>> {
  const here = await realAt(root);
  return async (name) => {
    const whole = name.replace(/^~(?=\/|$)/u, () => env.HOME ?? homedir());
    if (!isAbsolute(whole))
      throw new UsageError(
        `${file} cannot be read: "${oneLine(name, 200)}" is no whole path of a project`,
      );
    return resolve(whole) === resolve(root) || (here !== null && (await realAt(whole)) === here);
  };
}
