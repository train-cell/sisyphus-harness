/**
 * The setup of the person, as the command line keeps it, given to the server as its `site` port (plan Appendix C). The models file
 * (`config/models.json`) and the persona file (`SOUL.md`) are read and written here with the command's own rules: the same file, the
 * same validation, the same private mode. A key is a NAME in the file and never its value: the value is in the kernel, and nothing
 * here reads it. A write names the revision of what was read, and the revision is compared in the same turn as the write: a change that
 * came in since the read is not written. The turns of one app home wait for each other.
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
  SiteSoulCount,
} from "@harness/bff";
import { inTurn } from "../in-turn.ts";
import { kernelFor } from "../kernel.ts";
import { type ModelsFile, modelsIn, NO_MODELS, readModels } from "../models/settings.ts";
import { changeModels } from "../models/write.ts";
import { writePrivate } from "../private-file.ts";
import { hooksOf } from "./hooks.ts";
import { memoryChangesOf, memoryProgramOf, memorySiteOf } from "./memory.ts";
import { setupSiteOf } from "./setup.ts";

const SOUL_FILE = "SOUL.md";
/** The version before the last change. It is written by the same function as the persona itself. */
const SOUL_PREVIOUS = "SOUL.previous.md";

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The revision of the models as the command reads them: a digest of the file as it was parsed, so the same models have the same revision
 * whatever their spacing is. Null when there is no file.
 */
const revisionOf = (file: ModelsFile): string | null =>
  file === NO_MODELS ? null : digestOf(JSON.stringify(file));

/** The text of a file of the person, or null when there is no such file. */
async function textOf(place: string): Promise<string | null> {
  try {
    return await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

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
              modelsIn(`${JSON.stringify(built, null, 2)}\n`);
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
    soul: async (): Promise<SiteSoul> => {
      const text = await textOf(join(appHome, SOUL_FILE));
      const previous = await textOf(join(appHome, SOUL_PREVIOUS));
      return {
        text: text ?? "",
        revision: text === null ? null : digestOf(text),
        previous,
      };
    },
    soulCount: (text) =>
      withKernel(async (kernel): Promise<SiteSoulCount> => {
        try {
          const counted = await (await kernel.owner()).call("tokenizer.count", {
            text,
            serialized: false,
          });
          return { kind: "counted", tokens: counted.upper_bound };
        } catch {
          // Without a tokenizer the bytes stand in: a token is never less than one byte, so this never counts too few.
          return {
            kind: "estimated",
            tokens: Buffer.byteLength(text),
            note: "no tokenizer of this model is set up: the count is the bytes of the text",
          };
        }
      }),
    writeSoul: (expected, text) =>
      oneAtATime(appHome, () =>
        withKernel((kernel) =>
          inTurn(kernel, SOUL_FILE, async (): Promise<SiteSoulChange> => {
            const current = await textOf(join(appHome, SOUL_FILE));
            const revision = current === null ? null : digestOf(current);
            if (revision !== expected) return { kind: "stale", revision };
            // The version before is kept beside the file, so that a person may go back to it.
            // The version before is written first. A kill between the two writes leaves SOUL.md as it was, so the text the person
            // had is still in one of the two files, and the save did not happen; the reverse order could lose the current text.
            if (current !== null) await writePrivate(join(appHome, SOUL_PREVIOUS), current);
            await writePrivate(join(appHome, SOUL_FILE), text);
            return { kind: "written", revision: digestOf(text) };
          }),
        ),
      ),
    // A checkout without Python says so as the reason of the memory answers.
    ...memorySiteOf(program),
    ...memoryChangesOf(appHome, program),
    ...setupSiteOf({ appHome, env, root, program, oneAtATime: (job) => oneAtATime(appHome, job) }),
    close: () => program?.close() ?? Promise.resolve(),
    hooks: () => hooksOf(appHome),
  };
}
