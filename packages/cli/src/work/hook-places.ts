/** Where hooks lie: the ones that come with the program, then the ones of the person. Only what the owner has approved runs. */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WITH_THE_PROGRAM = resolve(fileURLToPath(import.meta.url), "../../../../../defaults/hooks");

export const hookFolders = (appHome: string): readonly string[] => [
  WITH_THE_PROGRAM,
  join(appHome, "hooks"),
];
