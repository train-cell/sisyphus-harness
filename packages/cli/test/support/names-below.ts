import { existsSync, readdirSync } from "node:fs";

/** The names of everything below a folder in which another program works. One that goes while this looks is no mistake, so it looks again. */
export function namesBelow(folder: string): string[] {
  for (;;) {
    try {
      return readdirSync(folder, { recursive: true, encoding: "utf8" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !existsSync(folder)) throw error;
    }
  }
}
