/**
 * The setup of the person, as the command line keeps it, given to the server as its `site` port (plan Appendix C). The models file
 * (`config/models.json`) and the persona file (`SOUL.md`) are read and written here with the command's own rules: the same file, the
 * same validation, the same private mode. A key is a NAME in the file and never its value: the value is in the kernel, and nothing
 * here reads it. A write names the digest of what was read; a file that changed since is not written.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Site,
  SiteModels,
  SiteModelsChange,
  SiteModelsWrite,
  SiteSoul,
  SiteSoulChange,
} from "@harness/bff";
import { MODELS_FILE, type ModelsFile, modelsIn, NO_MODELS } from "../models/settings.ts";
import { changeModels } from "../models/write.ts";
import { writePrivate } from "../private-file.ts";

const SOUL_FILE = "SOUL.md";

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The text of a file of the person, or null when there is no such file. */
async function textOf(place: string): Promise<string | null> {
  try {
    return await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The models of the person, read from the same text that the digest names, so the two never disagree. */
async function modelsOf(
  appHome: string,
): Promise<{ readonly file: ModelsFile; readonly revision: string | null }> {
  const text = await textOf(join(appHome, MODELS_FILE));
  return text === null
    ? { file: NO_MODELS, revision: null }
    : { file: modelsIn(text), revision: digestOf(text) };
}

function viewOf(file: ModelsFile, revision: string | null): SiteModels {
  return {
    revision,
    default: file.default,
    providers: file.providers.map((provider) => ({
      id: provider.id,
      dialect: provider.dialect,
      base_url: provider.base_url,
      // The name of the key, never its value: the page asks the kernel whether the key is set.
      secret: provider.secret,
      models: provider.models.map((model) => ({
        id: model.id,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
        priced: model.price !== null,
      })),
    })),
    routing: file.routing,
    ask_ports: file.ask_ports,
  };
}

/** The file the page asked for: its providers and their models in its order; the routing and the ports stay as they were. */
function fileFor(before: ModelsFile, next: SiteModelsWrite): ModelsFile {
  return {
    default: next.default,
    providers: next.providers.map((provider) => ({
      id: provider.id,
      dialect: provider.dialect,
      base_url: provider.base_url,
      secret: provider.secret,
      models: provider.models.map((model) => ({
        id: model.id,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
        // A price is kept as it was read: the page does not send it, and it is not a secret.
        price:
          before.providers
            .find((known) => known.id === provider.id)
            ?.models.find((known) => known.id === model.id)?.price ?? null,
      })),
    })),
    routing: before.routing,
    ask_ports: before.ask_ports,
  };
}

/** The site port for the app home of this person. */
export function siteOf(appHome: string): Site {
  return {
    models: async () => {
      const { file, revision } = await modelsOf(appHome);
      return viewOf(file, revision);
    },
    changeModels: async (expected, next): Promise<SiteModelsChange> => {
      const current = await modelsOf(appHome);
      if (current.revision !== expected) return { kind: "stale", revision: current.revision };
      const built = fileFor(current.file, next);
      // The file that would be written is checked by the reader's rules first: a file that the reader refuses is not written.
      try {
        modelsIn(`${JSON.stringify(built, null, 2)}\n`);
      } catch (error) {
        return {
          kind: "refused",
          reason: error instanceof Error ? error.message : "the file is not valid",
        };
      }
      await changeModels(appHome, () => built);
      return {
        kind: "written",
        models: viewOf(built, digestOf(`${JSON.stringify(built, null, 2)}\n`)),
      };
    },
    soul: async (): Promise<SiteSoul> => {
      const text = await textOf(join(appHome, SOUL_FILE));
      return { text: text ?? "", revision: text === null ? null : digestOf(text) };
    },
    writeSoul: async (expected, text): Promise<SiteSoulChange> => {
      const current = await textOf(join(appHome, SOUL_FILE));
      const revision = current === null ? null : digestOf(current);
      if (revision !== expected) return { kind: "stale", revision };
      await writePrivate(join(appHome, SOUL_FILE), text);
      return { kind: "written", revision: digestOf(text) };
    },
  };
}
