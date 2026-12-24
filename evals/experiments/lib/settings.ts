/** What an arm reads of the settings of its experiment. The whole file is checked and registered by the runner, before the first attempt. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../../../packages/protocol/src/index.ts";
import { ExperimentError } from "./errors.ts";
import type { Pace } from "./model-server.ts";

/** `evals/experiments`. */
export const HERE = resolve(fileURLToPath(import.meta.url), "../..");

/** What one arm does in another way than the others. */
export interface ArmSettings {
  readonly name: string;
  /** Switched on as an owner switches them on. Everything else stays as it is delivered. */
  readonly flags: readonly string[];
  /** Further words for the command `run`. */
  readonly options: readonly string[];
  /** The task is given in so many parts, and each part to an agent of its own. 1: one agent does it. */
  readonly workers: number;
  /** Models between which the program chooses. Empty: the default model does everything. */
  readonly routing: readonly string[];
  /** How the memory is searched, when the experiment asks the memory. */
  readonly search: "auto" | "hybrid" | null;
}

export interface TaskSettings {
  /** Commands that have to pass at the end. */
  readonly checks: readonly string[];
  /** `PATH: WHAT`, the same pieces of work for every arm. */
  readonly parts: readonly string[];
}

export interface PlayedModel {
  readonly context_window: number;
  readonly max_output_tokens: number;
  /** In dollars for a million tokens. Made up. */
  readonly price: {
    readonly input_per_mtok: number;
    readonly cached_input_per_mtok: number;
    readonly output_per_mtok: number;
    readonly as_of: string;
  };
}

export interface ExperimentSettings {
  readonly id: string;
  readonly folder: string;
  readonly arm: ArmSettings;
  readonly tasks: ReadonlyMap<string, TaskSettings>;
  readonly models: ReadonlyMap<string, PlayedModel>;
  readonly defaultModel: string;
  readonly pace: Pace | null;
  /** The played server says that it hands the words on to this computer. */
  readonly sentTo: string | null;
}

type Values = { readonly [name: string]: unknown };

export function readSettings(experiment: string, arm: string, here = HERE): ExperimentSettings {
  if (!/^[a-z0-9-]+$/.test(experiment))
    throw new ExperimentError("ERR_ARM_USAGE", "the experiment has no good name");
  const folder = join(here, experiment);
  const file = objectIn(join(folder, "experiment.json"));
  const known = objectIn(join(here, "models.json"));
  const played = members(file.played, "played");
  const arms = members(file.arms, "arms");
  const own = arms[arm];
  if (own === undefined)
    throw new ExperimentError(
      "ERR_ARM_USAGE",
      `${experiment} has no arm "${arm}", only ${Object.keys(arms).join(", ")}`,
    );
  const setup = members(members(own, arm).setup ?? {}, `${arm}: setup`);
  const names = texts(played.models, "played: models");
  const [first] = names;
  if (first === undefined) throw invalid("played: models is empty");
  const all = members(known.models, "models.json: models");
  const models = names.map((name): [string, PlayedModel] => {
    if (all[name] === undefined) throw invalid(`models.json has no ${name}`);
    return [name, all[name] as PlayedModel];
  });
  const usual = played.default ?? first;
  if (typeof usual !== "string" || !names.includes(usual))
    throw invalid("played: default is not one of its models");
  return {
    id: experiment,
    folder,
    arm: {
      name: arm,
      flags: texts(setup.flags ?? [], `${arm}: flags`),
      options: texts(setup.options ?? [], `${arm}: options`),
      workers: Number(setup.workers ?? 1),
      routing: texts(setup.routing ?? [], `${arm}: routing`),
      search: (setup.search as ArmSettings["search"] | undefined) ?? null,
    },
    tasks: new Map(
      Object.entries(members(file.tasks, "tasks")).map(([id, value]): [string, TaskSettings] => {
        const task = members(value, id);
        return [
          id,
          {
            checks: texts(task.checks ?? [], `${id}: checks`),
            parts: texts(task.parts ?? [], `${id}: parts`),
          },
        ];
      }),
    ),
    models: new Map(models),
    defaultModel: usual,
    pace: (played.pace as Pace | undefined) ?? null,
    sentTo: (played.sent_to as string | undefined) ?? null,
  };
}

const invalid = (why: string) => new ExperimentError("ERR_SETTINGS_INVALID", why);

function objectIn(path: string): Values {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new ExperimentError("ERR_ARM_USAGE", "there is no experiment with this name");
  }
  return members(parseStrict(text), "the file");
}

function members(value: unknown, what: string): Values {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalid(`${what} is no object`);
  return value as Values;
}

function texts(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((one) => typeof one === "string"))
    throw invalid(`${what} is no list of texts`);
  return value;
}
