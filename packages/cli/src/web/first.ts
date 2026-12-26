/**
 * What the first guide of the page needs (plan H13, M7.7): whether a person has seen it, and which model servers answer on this computer.
 * The mark is a file of the app folder and not of the browser, so it is the same in the window, in each browser and after a new sign-in.
 */
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Site } from "@harness/bff";
import { askPorts } from "../models/ask-port.ts";
import { readModels } from "../models/settings.ts";

export const FIRST_FILE = "config/first-guide.json";
/** So long all ports together may take. Each has a shorter limit of its own. */
const ASK_MS = 20_000;

export function firstSiteOf(
  appHome: string,
): Required<Pick<Site, "firstGuide" | "seeFirstGuide" | "answeringModels">> {
  const file = join(appHome, FIRST_FILE);
  return {
    firstGuide: async () => ({ is_seen: await isThere(file) }),
    seeFirstGuide: async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      try {
        await writeFile(file, '{ "is_seen": true }\n', { flag: "wx", mode: 0o600 });
      } catch (error) {
        // Seen twice is seen.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      return { is_seen: true };
    },
    // The same question as that of `models find`, but nothing is written and nothing is chosen.
    answeringModels: async () => {
      const { ask_ports } = await readModels(appHome);
      const servers = await askPorts(ask_ports, AbortSignal.timeout(ASK_MS));
      return {
        ports: ask_ports,
        servers: servers.map(({ port, models, needsKey }) => ({
          port,
          needs_key: needsKey,
          models: models.map(({ id }) => id),
        })),
      };
    },
  };
}

/** Whatever stands there was put there, so it counts as the mark, and `seeFirstGuide` never writes over it. */
async function isThere(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
