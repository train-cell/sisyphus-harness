/** Writes `$APP_HOME/config/models.json`. What the person has written by hand is kept: only the part that was asked for changes. */
import { join } from "node:path";
import { writePrivate } from "../private-file.ts";
import { MODELS_FILE, type ModelsFile, modelsIn, readModels } from "./settings.ts";

export async function changeModels(
  appHome: string,
  change: (before: ModelsFile) => ModelsFile,
): Promise<ModelsFile> {
  const text = `${JSON.stringify(change(await readModels(appHome)), null, 2)}\n`;
  // Read back by the same rules, so a file that would be refused later is never written.
  const after = modelsIn(text);
  await writePrivate(join(appHome, MODELS_FILE), text);
  return after;
}
