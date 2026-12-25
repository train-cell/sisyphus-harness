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
  /** The pieces of the task go to so many agents, and 1 is a single one. Null: the experiment says nothing about it. */
  readonly workers: number | null;
  /** How the memory is searched, when the experiment asks the memory. */
  readonly search: "auto" | "hybrid" | null;
}

export interface TaskSettings {
  /** Commands that have to pass at the end. */
  readonly checks: readonly string[];
  /** `PATH: WHAT`, the same pieces of work for every arm. */
  readonly parts: readonly string[];
  /** The task is done once more when everything is warm. */
  readonly isWarm: boolean;
  /** What is asked of the memory. */
  readonly query: string | null;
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

/** What is the same for every arm. */
export interface SharedSettings {
  readonly id: string;
  readonly folder: string;
  readonly tasks: ReadonlyMap<string, TaskSettings>;
  readonly models: ReadonlyMap<string, PlayedModel>;
  readonly defaultModel: string;
  /** Models between which the program may choose, the smallest first. Empty: the default model does everything. */
  readonly routing: readonly string[];
  readonly pace: Pace | null;
  /** The played server says that it hands the words on to this computer. */
  readonly sentTo: string | null;
}

export interface ExperimentSettings extends SharedSettings {
  readonly arm: ArmSettings;
}

export type Values = { readonly [name: string]: unknown };

export function readSettings(experiment: string, arm: string, here = HERE): ExperimentSettings {
  const [shared, file] = readShared(experiment, here);
  const arms = members(file.arms, "arms");
  const own = arms[arm];
  if (own === undefined)
    throw new ExperimentError(
      "ERR_ARM_USAGE",
      `${experiment} has no arm "${arm}", only ${Object.keys(arms).join(", ")}`,
    );
  const setup = members(members(own, arm).setup ?? {}, `${arm}: setup`);
  return {
    ...shared,
    arm: {
      name: arm,
      flags: texts(setup.flags ?? [], `${arm}: flags`),
      options: texts(setup.options ?? [], `${arm}: options`),
      workers: (setup.workers as number | undefined) ?? null,
      search: (setup.search as ArmSettings["search"] | undefined) ?? null,
    },
  };
}

/** Everything but the arm, and the file itself. */
export function readShared(experiment: string, here = HERE): readonly [SharedSettings, Values] {
  if (!/^[a-z0-9-]+$/.test(experiment))
    throw new ExperimentError("ERR_ARM_USAGE", "the experiment has no good name");
  const folder = join(here, experiment);
  const file = objectIn(join(folder, "experiment.json"));
  const played = members(file.played, "played");
  const names = texts(played.models, "played: models");
  const [first] = names;
  if (first === undefined) throw invalid("played: models is empty");
  const all = readModels(here);
  const models = names.map((name): [string, PlayedModel] => {
    const known = all.get(name);
    if (known === undefined) throw invalid(`models.json has no ${name}`);
    return [name, known];
  });
  const usual = played.default ?? first;
  if (typeof usual !== "string" || !names.includes(usual))
    throw invalid("played: default is not one of its models");
  const shared: SharedSettings = {
    id: experiment,
    folder,
    tasks: new Map(
      Object.entries(members(file.tasks, "tasks")).map(([id, value]): [string, TaskSettings] => {
        const task = members(value, id);
        return [
          id,
          {
            checks: texts(task.checks ?? [], `${id}: checks`),
            parts: texts(task.parts ?? [], `${id}: parts`),
            isWarm: task.warm === true,
            query: typeof task.query === "string" ? task.query : null,
          },
        ];
      }),
    ),
    models: new Map(models),
    defaultModel: usual,
    routing: texts(played.routing ?? [], "played: routing"),
    pace: played.pace === undefined ? null : paceIn(members(played.pace, "played: pace")),
    sentTo: (played.sent_to as string | undefined) ?? null,
  };
  return [shared, file];
}

/** The played models that every experiment may use. */
export function readModels(here = HERE): ReadonlyMap<string, PlayedModel> {
  const { models } = objectIn(join(here, "models.json"));
  return new Map(Object.entries(members(models, "models.json: models"))) as ReadonlyMap<
    string,
    PlayedModel
  >;
}

function paceIn(values: Values): Pace {
  const number = (name: keyof Pace, least: number): number => {
    const value = values[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < least)
      throw invalid(`played: pace has no ${name}`);
    return value;
  };
  return {
    ...{ answer_ms: number("answer_ms", 0), token_ms: number("token_ms", 0) },
    ...{ at_once: number("at_once", 1), slower: number("slower", 0) },
  };
}

export const invalid = (why: string) => new ExperimentError("ERR_SETTINGS_INVALID", why);

export function objectIn(path: string): Values {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new ExperimentError("ERR_ARM_USAGE", "there is no experiment with this name");
  }
  return members(parseStrict(text), "the file");
}

export function members(value: unknown, what: string): Values {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalid(`${what} is no object`);
  return value as Values;
}

export function texts(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((one) => typeof one === "string"))
    throw invalid(`${what} is no list of texts`);
  return value;
}
