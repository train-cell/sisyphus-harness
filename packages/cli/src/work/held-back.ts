/**
 * The models that do not get a feature although it is switched on, because their profile says no to it (plan §7.2, §8.1). A model that nobody
 * has measured has the careful settings, and these say no as well. Without this the person reads "on" and the model never sees it.
 */
import { BRAND } from "@harness/protocol";
import {
  chooseProfile,
  loadedOn,
  type ModelFacts,
  type ModelPlace,
  type ProfileChoice,
  readFacts,
} from "@harness/router";
import { ASKS_PROFILE } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import type { Look } from "../show/look.ts";
import { knownProfiles } from "./profile.ts";
import { projectAt } from "./project.ts";

export interface HeldBack {
  /** `provider/model`. */
  readonly model: string;
  readonly model_id: string;
  /** For the profile that would allow it: one of another version does not count. */
  readonly model_version: string;
  readonly why: string;
}

export interface Reach {
  /** The names of the models that get it. */
  readonly gets: readonly string[];
  readonly held_back: readonly HeldBack[];
  /** What is wrong with a file of a profile: it does not count then. */
  readonly problems: readonly string[];
  /** No model that is meant is set up. */
  readonly is_nobody: boolean;
}

/**
 * Which of the models that are set up get this feature. `isOn` says for which of them it is switched on, and `only` names the one that is
 * meant. Null: no profile has a word about it. Servers of this computer are asked for the version of their models, as a run does it, and
 * nobody else is.
 */
export async function reachOf(
  flag_id: string,
  isOn: (modelId: string) => boolean,
  { kernel, io }: { readonly kernel: KernelDoor; readonly io: Io },
  only: string | null = null,
): Promise<Reach | null> {
  const asked = ASKS_PROFILE.get(flag_id);
  if (asked === undefined) return null;
  const { providers } = await readModels(kernel.appHome);
  const meant = providers.flatMap(({ id, base_url, models }): ModelPlace[] =>
    models
      .filter((model) => only === null || model.id === only)
      .map((model) => ({ provider: id, baseUrl: base_url, modelId: model.id })),
  );
  const places = meant.filter(({ modelId }) => isOn(modelId));
  const is_nobody = meant.length === 0;
  if (places.length === 0) return { gets: [], held_back: [], problems: [], is_nobody };
  const { appHome } = kernel;
  const system = await kernel.system();
  const known = await knownProfiles({ system, appHome, root: await projectOf(io) });
  const now = new Date().toISOString();
  const all = await Promise.all(
    places.map(async (place) => {
      const facts = await readFacts(place, io.interrupted);
      const choice = chooseProfile(facts, known, now);
      const name = `${place.provider}/${place.modelId}`;
      if (choice.profile.settings[asked]) return { name, held: null };
      const why = await whyNot(place, facts, choice, asked, io.interrupted);
      const { model_id, version: model_version } = facts;
      return { name, held: { model: name, model_id, model_version, why } };
    }),
  );
  return {
    gets: all.flatMap(({ name, held }) => (held === null ? [name] : [])),
    held_back: all.flatMap(({ held }) => (held === null ? [] : [held])),
    problems: [...known.owner.problems, ...known.project.problems].map(
      ({ path, why, source }) => `${path} of the ${source} is not used: ${why}`,
    ),
    is_nobody,
  };
}

/** The project in which the command stands, because its profiles count there. In a folder that is none only the ones of the person count. */
async function projectOf(io: Io): Promise<string | null> {
  try {
    return (await projectAt(io.cwd, io.env)).ref.root;
  } catch (error) {
    if (error instanceof UsageError) return null;
    throw error;
  }
}

async function whyNot(
  place: ModelPlace,
  facts: ModelFacts,
  { source, profile, notes }: ProfileChoice,
  asked: string,
  signal: AbortSignal,
): Promise<string> {
  const id = profile.profile_id;
  if (source === "owner") return `your profile ${id} says "${asked}": false`;
  if (source === "project") return `the profile ${id} of this project says "${asked}": false`;
  if (source === "measured") return `its measured profile ${id} says "${asked}": false`;
  // A server that is silent has said no version, and then a profile that is there fits to none.
  const isSilent = facts.revision === null && (await loadedOn(place, signal)).state === "no_answer";
  if (isSilent) return "its server does not answer now, so nobody knows which profile it has";
  const [note] = notes;
  const careful = "the careful settings of such a model say no";
  return note === undefined ? `nobody has measured it, and ${careful}` : `${note}, and ${careful}`;
}

/** Below the line of the switch: who gets it, who does not, why, and what would change that. */
export function reachText(
  { gets, held_back, problems, is_nobody }: Reach,
  asked: string,
  look: Look,
): string[] {
  if (is_nobody)
    return [
      look.quiet("· no such model is set up yet, and one that nobody has measured does not get it"),
    ];
  return [
    ...problems.map((text) => look.warn(`! ${oneLine(text, 400)}`)),
    ...gets.map((name) => `  ${oneLine(name, 256)} gets it`),
    ...held_back.flatMap(({ model, model_id, model_version, why }) => [
      look.warn(`! ${oneLine(model, 256)} does not get it: ${oneLine(why, 400)}`),
      `  A profile of yours allows it, with "model_id": ${JSON.stringify(oneLine(model_id, 256))},`,
      `  "model_version": ${JSON.stringify(oneLine(model_version, 256))} and "${asked}": true`,
    ]),
    ...(held_back.length === 0
      ? []
      : [
          look.quiet(
            `· such a file lies in profiles/ of the app folder. "Profiles" in docs/guides/CLI.md of ${BRAND.name} shows a whole one`,
          ),
        ]),
  ];
}
