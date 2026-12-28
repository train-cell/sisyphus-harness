/**
 * Writes `$APP_HOME/config/models.json`. What the person has written by hand is kept: only the part that was asked for changes. The terminal
 * and the pages take turns, so nobody writes over what another one has just said it did.
 */
import { join } from "node:path";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { writePrivate } from "../private-file.ts";
import {
  ALIASES_FILE,
  aliasesIn,
  MODELS_FILE,
  type ModelsFile,
  modelsIn,
  readModels,
} from "./settings.ts";

export const changeModels = (
  kernel: Pick<KernelDoor, "system" | "appHome">,
  change: (before: ModelsFile) => ModelsFile,
): Promise<ModelsFile> =>
  inTurn(kernel, MODELS_FILE, async () => {
    const { appHome } = kernel;
    // The aliases have a file of their own: the kernel reads config/models.json and refuses a key that it does not know.
    const before = await readModels(appHome);
    // A change that does not mention the aliases keeps them, and each change is checked against the models that it leaves.
    const { aliases = before.aliases ?? {}, ...models } = change(before);
    const text = `${JSON.stringify(models, null, 2)}\n`;
    // Read back by the same rules, so a file that would be refused later is never written.
    const after = modelsIn(text);
    const aliasText = `${JSON.stringify(aliases, null, 2)}\n`;
    aliasesIn(aliasText, after.providers);
    await writePrivate(join(appHome, MODELS_FILE), text);
    if (Object.keys(aliases).length > 0) await writePrivate(join(appHome, ALIASES_FILE), aliasText);
    return Object.keys(aliases).length === 0 ? after : { ...after, aliases };
  });
