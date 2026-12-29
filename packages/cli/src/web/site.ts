/**
 * The setup of the person, as the command line keeps it, given to the server as its `site` port (plan Appendix C). The models file
 * (`config/models.json`) and the persona file (`SOUL.md`) are read and written here with the command's own rules: the same file, the
 * same validation, the same private mode. A key is a NAME in the file and never its value: the value is in the kernel, and nothing
 * here reads it. A write names the revision of what was read, and the revision is compared in the same turn as the write: a change that
 * came in since the read is not written. The turns of one app home wait for each other.
 */
import { createHash } from "node:crypto";
import type { Site, SiteModels, SiteModelsChange, SiteModelsWrite } from "@harness/bff";
import { kernelFor } from "../kernel.ts";
import {
  goneIn,
  MODELS_FILE,
  type ModelsFile,
  modelsIn,
  NO_MODELS,
  type ProviderSettings,
  readModels,
} from "../models/settings.ts";
import { changeModels, modelsText } from "../models/write.ts";
import { firstSiteOf } from "./first.ts";
import { growSiteOf, makeFor } from "./grow.ts";
import { hooksOf } from "./hooks.ts";
import { learnSiteOf } from "./learn.ts";
import { memoryChangesOf, memoryProgramOf, memorySiteOf } from "./memory.ts";
import { answerFolderOf, folderAskOf, permissionsOf } from "./permissions.ts";
import { picturesOf } from "./pictures.ts";
import { setupSiteOf } from "./setup.ts";
import { soulSiteOf } from "./soul.ts";
import { voiceSiteOf } from "./voice.ts";
import { whatsAppSiteOf } from "./whatsapp.ts";

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The revision of the models as the command reads them: a digest of the file as it was parsed, so the same models have the same revision
 * whatever their spacing is. Null when there is no file.
 */
const revisionOf = (file: ModelsFile): string | null =>
  file === NO_MODELS ? null : digestOf(JSON.stringify(file));

/** A write that named a revision the file does not have now. Nothing is written. */
class Stale extends Error {
  readonly revision: string | null;
  constructor(revision: string | null) {
    super("the file changed since it was read");
    this.revision = revision;
  }
}

/** A file that the reader of the command would refuse. Nothing is written. */
class Refused extends Error {}

function viewOf(file: ModelsFile, revision: string | null): SiteModels {
  const gone = new Set(goneIn(file));
  return {
    revision,
    default: file.default,
    providers: file.providers.map((provider) => ({
      id: provider.id,
      dialect: provider.dialect,
      base_url: provider.base_url,
      // The name of the key, never its value: the page asks the kernel whether the key is set.
      secret: provider.secret,
      ...(provider.keys === undefined ? {} : { more_keys: provider.keys.slice(1) }),
      models: provider.models.map((model) => ({
        id: model.id,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
        most_tokens_per_picture: model.most_tokens_per_picture,
        efforts: model.efforts,
        priced: model.price !== null,
      })),
    })),
    routing: file.routing,
    ask_ports: file.ask_ports,
    aliases: Object.entries(file.aliases ?? {})
      .map(([name, model]) => ({ name, model, is_gone: gone.has(name) }))
      .sort((one, other) => (one.name < other.name ? -1 : 1)),
    aliases_problem: file.aliases_problem ?? null,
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
      ...keysFor(
        before.providers.find((known) => known.id === provider.id),
        provider.secret,
      ),
      models: provider.models.map((model) => {
        const old = before.providers
          .find((known) => known.id === provider.id)
          ?.models.find((known) => known.id === model.id);
        return {
          id: model.id,
          context_window: model.context_window,
          max_output_tokens: model.max_output_tokens,
          // What the page does not send is kept as it was read. None of it is a secret.
          most_tokens_per_picture: old?.most_tokens_per_picture ?? null,
          efforts: old?.efforts ?? null,
          price: old?.price ?? null,
        };
      }),
    })),
    routing: before.routing,
    ask_ports: before.ask_ports,
  };
}

/** The page shows and sends one key. Where the person has written several, they stay, and only the file changes them. */
function keysFor(
  old: ProviderSettings | undefined,
  secret: string | null,
): Pick<ProviderSettings, "secret" | "keys"> {
  if (old?.keys === undefined) return { secret };
  if (secret === old.secret) return { secret, keys: old.keys };
  throw new Refused(`${old.id} has several keys. Change the list "keys" in ${MODELS_FILE}`);
}

/** The last turn of each app home within this page, so that many changes at once do not open many connections to the kernel. */
const turns = new Map<string, Promise<unknown>>();

/** Runs a job after the turns that came before it on the same app home, and gives the job's answer or error to its caller. */
function oneAtATime<T>(appHome: string, job: () => Promise<T>): Promise<T> {
  const before = turns.get(appHome) ?? Promise.resolve();
  const turn = before.then(job);
  turns.set(
    appHome,
    // intentionally ignored: the next turn waits for this one whatever it did, and this caller gets the error from `turn` itself
    turn.catch(() => undefined),
  );
  return turn;
}

/** What the site needs beside the app home: how the kernel is found, and the folder of the project of the page. */
export interface SiteAround {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly root: string | null;
}

/** The site port for the app home of this person. */
export function siteOf(
  appHome: string,
  { env, root }: SiteAround = { env: { APP_HOME: appHome }, root: null },
): Site & { close(): Promise<void> } {
  // One program of the memory for the page: it starts with the first question, and `close` ends it.
  const program = memoryProgramOf(appHome);
  const withKernel = kernelFor(env);
  const voice = voiceSiteOf(appHome, env);
  const channel = whatsAppSiteOf(appHome, env);
  const growth = growSiteOf(makeFor(appHome, env));
  return {
    models: async () => {
      const file = await readModels(appHome);
      return viewOf(file, revisionOf(file));
    },
    changeModels: (expected, next) =>
      oneAtATime(appHome, async (): Promise<SiteModelsChange> => {
        try {
          const change = (before: ModelsFile): ModelsFile => {
            // The revision is that of the file as it is in this turn, so the write follows the comparison without a read in between.
            const now = revisionOf(before);
            if (now !== expected) throw new Stale(now);
            const built = fileFor(before, next);
            // The file that would be written is checked by the reader's rules first: a file that the reader refuses is not written.
            try {
              modelsIn(modelsText(built));
            } catch (error) {
              throw new Refused(error instanceof Error ? error.message : "the file is not valid");
            }
            return built;
          };
          const after = await withKernel((kernel) => changeModels(kernel, change));
          return { kind: "written", models: viewOf(after, revisionOf(after)) };
        } catch (error) {
          if (error instanceof Stale) return { kind: "stale", revision: error.revision };
          if (error instanceof Refused) return { kind: "refused", reason: error.message };
          throw error;
        }
      }),
    ...soulSiteOf({ appHome, withKernel, oneAtATime: (job) => oneAtATime(appHome, job) }),
    // A checkout without Python says so as the reason of the memory answers.
    ...memorySiteOf(program),
    ...firstSiteOf(appHome),
    ...memoryChangesOf(appHome, program),
    ...setupSiteOf({ appHome, env, root, program, oneAtATime: (job) => oneAtATime(appHome, job) }),
    ...learnSiteOf({ appHome, env }),
    hear: voice.hear,
    say: voice.say,
    pictures: picturesOf(appHome),
    whatsApp: channel.whatsApp,
    pairWhatsApp: channel.pairWhatsApp,
    stopPairing: channel.stopPairing,
    growing: growth.growing,
    grow: growth.grow,
    stopGrowing: growth.stopGrowing,
    channelState: () =>
      withKernel(async (kernel) => {
        const { channelStateOf } = await import("../gateway/state.ts");
        return channelStateOf(await kernel.system(), appHome);
      }),
    close: async () => {
      await Promise.all([program?.close(), voice.close(), channel.close(), growth.close()]);
    },
    hooks: () => hooksOf(appHome),
    permissions: () => permissionsOf(appHome),
    folder: async () => (root === null ? null : folderAskOf(appHome, root)),
    answerFolder: async (sha256, word) =>
      root === null ? null : oneAtATime(appHome, () => answerFolderOf(appHome, root, sha256, word)),
  };
}
