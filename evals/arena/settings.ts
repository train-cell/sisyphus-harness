/**
 * The settings of an arm, as the owner wrote them for the Arena: `config/models.json` and `config/limits.json` as in every home, and
 * `arm/flags.json` with the switches of the arm. Whatever would spoil a measurement is refused here, before a model is asked.
 */
import { existsSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { whyAway } from "../../packages/cli/src/models/ask-port.ts";
import {
  isLoopback,
  type ModelsFile,
  quoted,
  readModels,
} from "../../packages/cli/src/models/settings.ts";
import {
  EVERY_MODEL,
  EVOLVE_FLAGS,
  type FlagValue,
  KNOWN_FLAGS,
  type KnownFlag,
  LEARNING_FLAGS,
  storedFlags,
  storeFlag,
} from "../../packages/cli/src/work/flags.ts";
import {
  type ChosenModel,
  chooseModel,
  keyMissing,
  meet,
  mustBeUsable,
} from "../../packages/cli/src/work/provider.ts";
import { parseStrict } from "../../packages/protocol/src/index.ts";
import { ExperimentError } from "../experiments/lib/errors.ts";
import type { Home } from "../experiments/lib/home.ts";

/** What the arms file says about the model. */
export interface ArmFile {
  readonly model: string;
  readonly isLocal: boolean;
}

export interface Switch {
  readonly flag: KnownFlag;
  readonly value: FlagValue;
}

const SWITCHES = "arm/flags.json";
/** They work after the answer, when the numbers of the attempt are written already, and a home ends with its attempt. */
const AFTERWARDS = new Set([...EVOLVE_FLAGS, ...LEARNING_FLAGS].map(({ flag_id }) => flag_id));

const refused = (message: string) => new ExperimentError("ERR_ARM_NOT_READY", message);

/** The switches of the arm: `{"tools.deferral": true}`. Without the file every switch is off. */
export function readSwitches(appHome: string): readonly Switch[] {
  const file = join(appHome, SWITCHES);
  if (!existsSync(file)) return [];
  const given: unknown = parseStrict(readFileSync(file, "utf8"));
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw refused(
      'flags.json has the name of each switch with its value: {"tools.deferral": true}',
    );
  return Object.entries(given).map(([name, value]) => {
    const flag = KNOWN_FLAGS.find(({ flag_id }) => flag_id === name);
    if (flag === undefined) throw refused(`flags.json: there is no switch ${quoted(name)}`);
    if (AFTERWARDS.has(name))
      throw refused(`flags.json: ${name} works after the answer, so no attempt could show it`);
    const said = flagValueOf(value);
    const problem = said === null ? "must be true, false or a number" : flag.problem(said);
    if (said === null || problem !== null) throw refused(`flags.json: ${name} ${problem}`);
    return { flag, value: said };
  });
}

function flagValueOf(value: unknown): FlagValue | null {
  if (typeof value === "boolean") return { kind: "switch", value };
  return typeof value === "number" ? { kind: "number", value } : null;
}

export async function setSwitches({ system, owner }: Home, all: readonly Switch[]): Promise<void> {
  const rows = all.length === 0 ? [] : await storedFlags(system);
  for (const { flag, value } of all) {
    const before = rows.find(
      ({ flag_id, model_id }) => flag_id === flag.flag_id && model_id === EVERY_MODEL,
    );
    await storeFlag(owner, flag, value, EVERY_MODEL, before);
  }
}

/**
 * The environment of the kernel. The keychain of macOS is found by the home folder of the person, so a kernel that has to use a key gets
 * that one. The program and the commands of the model keep the empty home of the attempt.
 */
export async function envOfKernel(
  appHome: string,
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const { providers } = await readModels(appHome);
  return providers.every(({ secret }) => secret === null)
    ? env
    : { ...env, HOME: userInfo().homedir };
}

/** The one model of the arm, `PROVIDER/MODEL`, when a run could ask it now. No model is asked for that. */
export async function mustWork(
  { path, system }: Home,
  arm: ArmFile,
  signal: AbortSignal,
): Promise<string> {
  const file = await readModels(path);
  const chosen = chooseModel(file, onlyModelOf(file, arm.model));
  mustBeUsable(chosen);
  await placeOf(chosen, arm, signal);
  const noKey = await keyMissing(chosen, system);
  if (noKey !== null) throw refused(`${noKey}. ${WHO_KEEPS_KEYS}`);
  const { refusal } = await system.call("guards.owner_budget", {
    ...{ provider_id: chosen.provider.id, tokens_high: 0 },
    cost_usd_high: isPriced(chosen) ? A_CENT : 0,
  });
  if (refusal !== null)
    throw refused(`limits.json allows no request to ${chosen.name}: ${refusal.message}`);
  return chosen.name;
}

/** Without it a person would store the key again and again: each attempt has a kernel of its own, and a debug build forgets with its end. */
const WHO_KEEPS_KEYS =
  "A debug build of the kernel keeps no key: cargo build --locked --release --workspace makes one that does";
/** The limits do not look at less than this. */
const A_CENT = 0.01;

const isPriced = ({ info: { price } }: ChosenModel): boolean =>
  price !== null && price.inputPerMtok + price.cachedInputPerMtok + price.outputPerMtok > 0;

/** With a second model nobody could say to which one the numbers belong. */
function onlyModelOf({ providers, routing }: ModelsFile, wanted: string): string {
  const all = providers.flatMap(({ id, models }) => models.map((model) => ({ id, model })));
  const [only, second] = all;
  if (only === undefined || second !== undefined || routing !== null)
    throw refused("models.json has to have one provider with one model, and no routing");
  if (only.model.id !== wanted)
    throw refused(`the arm says ${wanted}, and models.json has ${only.model.id}`);
  return `${only.id}/${only.model.id}`;
}

/** The addresses of this computer to which the kernel sends a key. */
const BY_NUMBER = new Set(["127.0.0.1", "[::1]"]);

/** `local` decides whether money is counted, so it has to be true. */
async function placeOf(chosen: ChosenModel, arm: ArmFile, signal: AbortSignal): Promise<void> {
  const { base_url, secret } = chosen.provider;
  const address = new URL(base_url);
  if (isLoopback(address)) {
    // The kernel sends a key to no name, because a name can lead anywhere. Without a key the program asks the server itself.
    if (secret !== null && !BY_NUMBER.has(address.hostname))
      throw refused(
        `${chosen.name} has a key, so write 127.0.0.1 or [::1] for this computer, and not ${address.hostname}`,
      );
    const away = await whyAway(base_url, chosen.info.id, signal);
    if (away !== null) throw refused(`${chosen.name}: ${away} (${base_url})`);
  }
  const { isLocal } = await meet(chosen, signal);
  if (isLocal !== arm.isLocal)
    throw refused(
      isLocal
        ? `${chosen.name} works on this computer, so the entry of the arm needs "local": true`
        : `${chosen.name} does not work on this computer, so the entry of the arm must not say "local": true`,
    );
}
