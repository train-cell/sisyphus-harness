/**
 * Writes `$APP_HOME/config/models.json`. What the person has written by hand is kept: only the part that was asked for changes. The terminal
 * and the pages take turns, so nobody writes over what another one has just said it did.
 */
import { join } from "node:path";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { writePrivate } from "../private-file.ts";
import { MODELS_FILE, type ModelsFile, modelsIn, readModels } from "./settings.ts";

export const changeModels = (
  kernel: Pick<KernelDoor, "system" | "appHome">,
  change: (before: ModelsFile) => ModelsFile,
): Promise<ModelsFile> =>
  inTurn(kernel, MODELS_FILE, async () => {
    const { appHome } = kernel;
    const text = `${JSON.stringify(change(await readModels(appHome)), null, 2)}\n`;
    // Read back by the same rules, so a file that would be refused later is never written.
    const after = modelsIn(text);
    await writePrivate(join(appHome, MODELS_FILE), text);
    return after;
  });
