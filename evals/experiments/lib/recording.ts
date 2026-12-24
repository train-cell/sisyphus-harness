/**
 * The played model of a task: what it says, turn by turn, and when. One recording belongs to one task and to every arm of the experiment, so
 * the arms differ only by what the harness shows to the model. It is found by the words of the task, because an arm is given nothing else.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseStrict } from "../../../packages/protocol/src/index.ts";
import { type Cassette, parseCassette } from "../../../packages/testkit/src/index.ts";
import { ExperimentError } from "./errors.ts";

export interface Recording {
  /** The ID of the task. */
  readonly task: string;
  /** By the ID of the played model. */
  readonly models: ReadonlyMap<string, Cassette>;
}

export const FORMAT = "played_task/1";

export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The one recording in `folder` that was made for exactly these words. */
export function recordingFor(folder: string, prompt: string): Recording {
  const wanted = digestOf(prompt);
  const found = readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => read(join(folder, name)))
    .filter(({ prompt_sha256 }) => prompt_sha256 === wanted);
  const [one, second] = found;
  if (one === undefined)
    throw new ExperimentError(
      "ERR_RECORDING_MISSING",
      `no recording was made for this task (${wanted.slice(0, 12)})`,
    );
  if (second !== undefined)
    throw new ExperimentError(
      "ERR_RECORDING_INVALID",
      `${one.task} and ${second.task} were recorded for the same words`,
    );
  return { task: one.task, models: one.models };
}

interface Stored extends Recording {
  readonly prompt_sha256: string;
}

function read(path: string): Stored {
  const name = basename(path, ".json");
  const wrong = (why: string) => new ExperimentError("ERR_RECORDING_INVALID", `${name}: ${why}`);
  const value = parseStrict(readFileSync(path, "utf8")) as {
    readonly [key: string]: unknown;
  } | null;
  if (value === null || typeof value !== "object" || value.format !== FORMAT)
    throw wrong(`it is not ${FORMAT}`);
  const { task, prompt_sha256, models } = value;
  if (task !== name) throw wrong("it names another task than its file does");
  if (typeof prompt_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(prompt_sha256))
    throw wrong("it does not say for which words it was made");
  if (typeof models !== "object" || models === null || Array.isArray(models))
    throw wrong("it has no models");
  const cassettes = Object.entries(models).map(([id, turns]): [string, Cassette] => [
    id,
    parseCassette({
      cassette_version: 1,
      name: `${name}-${id}`,
      model: { id, provider: "played" },
      turns,
    }),
  ]);
  if (cassettes.length === 0) throw wrong("it has no models");
  return { task: name, prompt_sha256, models: new Map(cassettes) };
}
