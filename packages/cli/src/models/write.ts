/**
 * Writes `$APP_HOME/config/models.json`. What the person has written by hand is kept: only the part that was asked for changes. The terminal
 * and the pages take turns, so nobody writes over what another one has just said it did.
 */
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { UsageError } from "../errors.ts";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { writePrivate } from "../private-file.ts";
import {
  ALIASES_FILE,
  aliasesIn,
  MODELS_FILE,
  type ModelsFile,
  modelsIn,
  type ProviderSettings,
  readModels,
} from "./settings.ts";

/** Nobody has named an advisor, so the file says nothing of one: a version of the program that knows no such word could not read it after a way back. */
const kept = (name: string, value: unknown): unknown =>
  name === "advisor" && value === null ? undefined : value;

/** A provider as it stands in the file: several keys in the place of the one. */
export function asWritten({ secret, keys, models, ...provider }: ProviderSettings): object {
  return { ...provider, ...(keys === undefined ? { secret } : { keys }), models };
}

/** The file as it is written. */
export const modelsText = (models: ModelsFile): string =>
  `${JSON.stringify({ ...models, providers: models.providers.map(asWritten) }, kept, 2)}\n`;

export const changeModels = (
  kernel: Pick<KernelDoor, "system" | "appHome">,
  change: (before: ModelsFile) => ModelsFile,
): Promise<ModelsFile> =>
  inTurn(kernel, MODELS_FILE, async () => {
    const { appHome } = kernel;
    const before = await readModels(appHome);
    // The aliases have a file of their own: the kernel reads config/models.json and refuses a key that it does not know.
    const { aliases, aliases_problem: _, ...models } = change(before);
    const text = modelsText(models);
    // Read back by the same rules, so a file that would be refused later is never written.
    const after = modelsIn(text);
    const old = before.aliases ?? {};
    // A change that says nothing of the aliases leaves their file as it is, whatever stands in it.
    const names = aliases === undefined || isDeepStrictEqual(aliases, old) ? null : aliases;
    if (names !== null) {
      if (before.aliases_problem !== undefined) throw new UsageError(before.aliases_problem);
      // A name that is given now needs a model that is there. An older one may wait for its model.
      const isNew = ([name, target]: [string, string]) => old[name] !== target;
      const given = Object.fromEntries(Object.entries(names).filter(isNew));
      aliasesIn(JSON.stringify(given), after.providers);
      aliasesIn(JSON.stringify(names), null);
    }
    await writePrivate(join(appHome, MODELS_FILE), text);
    if (names !== null)
      await writePrivate(join(appHome, ALIASES_FILE), `${JSON.stringify(names, null, 2)}\n`);
    return readModels(appHome);
  });
