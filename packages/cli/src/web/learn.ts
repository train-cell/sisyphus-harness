/** What the pages of "Learn" need from this computer and the kernel does not say alone: the edits of a person, and the level of each model. */
import type { Site, SiteModelLevel } from "@harness/bff";
import { readFacts } from "@harness/router";
import { editsOf } from "../history/edits.ts";
import { kernelFor } from "../kernel.ts";
import { levelOf } from "../models/levels.ts";
import { readModels } from "../models/settings.ts";
import { fileOf } from "./setup.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** So long the servers of this computer may take to say which version of a model they have. */
const FACTS_MS = 10_000;

export function learnSiteOf({
  appHome,
  env,
}: {
  readonly appHome: string;
  readonly env: Env;
}): Pick<Site, "editsOfPart" | "modelLevels"> {
  const withKernel = kernelFor(env);
  return {
    editsOfPart: (artifact_id) =>
      withKernel(async (door) => {
        const edits = await editsOf(await door.system(), appHome, artifact_id);
        return { ...edits, files: edits.files.map(fileOf) };
      }),
    // The level belongs to one exact version of a model, and only its server knows which one it has now.
    modelLevels: () =>
      withKernel(async (door): Promise<SiteModelLevel[]> => {
        const [system, { providers }] = await Promise.all([door.system(), readModels(appHome)]);
        const signal = AbortSignal.timeout(FACTS_MS);
        return Promise.all(
          providers.flatMap((provider) =>
            provider.models.map(async ({ id }) => {
              const place = { provider: provider.id, baseUrl: provider.base_url, modelId: id };
              const facts = await readFacts(place, signal);
              const { version, quantization } = facts;
              const level = await levelOf(system, facts);
              return { provider_id: provider.id, model_id: id, version, quantization, level };
            }),
          ),
        );
      }),
  };
}
