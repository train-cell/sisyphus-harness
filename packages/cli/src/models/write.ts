/** Writes `$APP_HOME/config/models.json`. What the person has written by hand is kept: only the part that was asked for changes. */
import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MODELS_FILE, type ModelsFile, modelsIn, readModels } from "./settings.ts";

export async function changeModels(
  appHome: string,
  change: (before: ModelsFile) => ModelsFile,
): Promise<ModelsFile> {
  const text = `${JSON.stringify(change(await readModels(appHome)), null, 2)}\n`;
  // Read back by the same rules, so a file that would be refused later is never written.
  const after = modelsIn(text);
  const place = join(appHome, MODELS_FILE);
  await mkdir(dirname(place), { recursive: true, mode: 0o700 });
  const part = `${place}.${randomBytes(6).toString("hex")}`;
  try {
    const handle = await open(part, "wx", 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, place);
  } finally {
    await rm(part, { force: true });
  }
  return after;
}
