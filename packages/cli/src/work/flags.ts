/** The switches of the program: every feature that a run can do without has one, and each is off until it is switched on (plan §4 rule 6). */
import { ACP_FLAG } from "@harness/acp/flag";
import { DOCKER_FLAG, SSH_FLAG } from "@harness/backends";
import { CONTEXT_FLAGS } from "@harness/context";
import { GATEWAY_FLAGS, VOICE_FLAGS } from "@harness/gateways";
import { HOOKS_FLAG } from "@harness/hooks";
import { ORCHESTRATION_FLAGS, REVIEW_FLAG } from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { RECIPES_FLAG } from "@harness/router";
import { RUNTIME_FLAGS } from "@harness/runtime";
import { OWN_TOOL_FLAGS, TOOL_FLAGS } from "@harness/tools";
import { SKILLS_FLAG } from "../parts/skill.ts";
import { TOOLPACKS_FLAG } from "../parts/toolpacks.ts";

export type FeatureFlag = ContractTypes["FeatureFlag"];
export type FlagValue = ContractTypes["FlagValue"];

/** The row that counts for every model without a row of its own. */
export const EVERY_MODEL = "*";

export interface KnownFlag {
  readonly flag_id: string;
  readonly what: string;
  readonly off: FlagValue;
  /** Null when the value may be used, else what is wrong with it. */
  readonly problem: (value: FlagValue) => string | null;
}

const asSwitch = ({ flag_id, what }: Pick<KnownFlag, "flag_id" | "what">): KnownFlag => ({
  flag_id,
  what,
  off: { kind: "switch", value: false },
  problem: ({ kind }) => (kind === "switch" ? null : "must be on or off"),
});

export const HOOKS: KnownFlag = asSwitch(HOOKS_FLAG);

/** The WhatsApp channel of the owner. The plugin has the same name for it, and is not loaded for it: the folder of the plugin can be removed. */
export const WHATSAPP: KnownFlag = asSwitch({
  flag_id: "gateway.whatsapp",
  what: "WhatsApp: the owner's chat with the assistant, through a plugin of its own",
});

/** The switches of the self-upgrade engine. The program behind them is `python/harness_evolve`, and it reads them itself. */
export const OBSERVE = "evolve.observe";
export const PROPOSE = "evolve.propose";
export const RADAR = "evolve.radar";
export const HOMEOSTASIS = "evolve.homeostasis";
/** The hour when the nightly work of the lasting program begins, local time: a whole number from 0 to 23. */
export const NIGHT_HOUR = "daemon.night_hour";
export const DEFAULT_NIGHT_HOUR = 3;
export const NIGHT_HOUR_FLAG: KnownFlag = {
  flag_id: NIGHT_HOUR,
  what: "The hour when the nightly work begins, local time, from 0 to 23 (3 when nothing is set)",
  off: { kind: "number", value: DEFAULT_NIGHT_HOUR },
  problem: (value) =>
    value.kind === "number" &&
    Number.isInteger(value.value) &&
    value.value >= 0 &&
    value.value <= 23
      ? null
      : "must be a whole hour from 0 to 23",
};
/** So long the steps of one night may work together, in minutes. */
export const NIGHT_MINUTES = "daemon.night_minutes";
export const DEFAULT_NIGHT_MINUTES = 240;
const [FEWEST_MINUTES, MOST_MINUTES] = [10, 720];
export const isNightMinutes = (value: number): boolean =>
  Number.isInteger(value) && value >= FEWEST_MINUTES && value <= MOST_MINUTES;
const NIGHT_MINUTES_FLAG: KnownFlag = {
  flag_id: NIGHT_MINUTES,
  what: `So many minutes the nightly work may take in one night, all its steps together, from ${FEWEST_MINUTES} to ${MOST_MINUTES} (${DEFAULT_NIGHT_MINUTES} when nothing is set)`,
  off: { kind: "number", value: DEFAULT_NIGHT_MINUTES },
  problem: (value) =>
    value.kind === "number" && isNightMinutes(value.value)
      ? null
      : `must be a whole number of minutes from ${FEWEST_MINUTES} to ${MOST_MINUTES}`,
};
export const EVOLVE_FLAGS: readonly KnownFlag[] = [
  {
    flag_id: OBSERVE,
    what: "Looks for what fails, repeats or costs too much in the work that has ended, by codes and numbers and never by your words",
  },
  {
    flag_id: PROPOSE,
    what: "Tries out with made-up examples what failed more than once, and suggests changes. Nothing that is in use changes by this alone",
  },
  {
    flag_id: RADAR,
    what: "Reads the public release pages of six other agent programs once a day, and keeps short idea cards. It sends nothing about you",
  },
  {
    flag_id: HOMEOSTASIS,
    what: "Counts for 30 days what each plugin is used for and costs, and marks the ones that nobody uses. Putting one away takes the gate or your yes",
  },
].map(asSwitch);

/**
 * The two switches of learning from the words of the person (plan §9.2). The runtime has the same list under the same name;
 * a test keeps this list and that one equal, so a flag that is added there is not missing here.
 */
export const LEARNING_FLAGS: readonly KnownFlag[] = [
  {
    flag_id: "learning.corrections",
    what: "Makes a test and a proposal of a correction you make in a conversation, and waits for your yes",
  },
  {
    flag_id: "learning.experience",
    what: "Makes a skill draft of a hard task that worked in the end, after at least two failed attempts",
  },
].map(asSwitch);

export const KNOWN_FLAGS: readonly KnownFlag[] = [
  ...EVOLVE_FLAGS,
  ...LEARNING_FLAGS,
  ...Object.values(RUNTIME_FLAGS),
  ...Object.values(CONTEXT_FLAGS).map(asSwitch),
  ...Object.values(TOOL_FLAGS).map(asSwitch),
  ...Object.values(OWN_TOOL_FLAGS).map(asSwitch),
  ...Object.values(ORCHESTRATION_FLAGS).map(asSwitch),
  ...Object.values(GATEWAY_FLAGS).map(asSwitch),
  asSwitch(ACP_FLAG),
  WHATSAPP,
  ...Object.values(VOICE_FLAGS).map(asSwitch),
  HOOKS,
  asSwitch(DOCKER_FLAG),
  asSwitch(SSH_FLAG),
  asSwitch(RECIPES_FLAG),
  asSwitch(REVIEW_FLAG),
  asSwitch(SKILLS_FLAG),
  asSwitch(TOOLPACKS_FLAG),
  NIGHT_HOUR_FLAG,
  NIGHT_MINUTES_FLAG,
].sort((a, b) => (a.flag_id < b.flag_id ? -1 : 1));

/** Whether a switch is on for a model: its own row, else the one for every model, else off. */
export function isOn(flag_id: string, modelId: string, rows: readonly FeatureFlag[]): boolean {
  const mine = rows.filter((row) => row.flag_id === flag_id);
  const row =
    mine.find(({ model_id }) => model_id === modelId) ??
    mine.find(({ model_id }) => model_id === EVERY_MODEL);
  return row?.value.kind === "switch" && row.value.value;
}

/** For a run with `--all-off`: whatever is stored, no switch counts, and nothing that the harness has learned (plan §4 rule 6). */
export interface AllOff {
  readonly allOff?: true;
}

/** The switches that count for a run and for every agent of it. */
export const flagsFor = async (
  system: KernelClient,
  { allOff }: AllOff,
): Promise<readonly FeatureFlag[]> => (allOff === true ? [] : storedFlags(system));

/** Every row that is stored, for all packages. */
export async function storedFlags(system: KernelClient): Promise<FeatureFlag[]> {
  const rows: FeatureFlag[] = [];
  let after: string | undefined;
  do {
    const page = await system.call("flags.list", after === undefined ? {} : { cursor: after });
    rows.push(...page.items);
    after = page.next_cursor ?? undefined;
  } while (after !== undefined);
  return rows;
}

/** Whether a run of this model may propose jobs to the person: the owner has switched the tool on. */
export const maySchedule = async (system: KernelClient, modelId: string): Promise<boolean> =>
  isOn(OWN_TOOL_FLAGS.schedule.flag_id, modelId, await storedFlags(system));

/** Stores a value for one model or for every model. What was measured about the flag stays with it. */
export function storeFlag(
  owner: KernelClient,
  { flag_id, off }: KnownFlag,
  value: FlagValue,
  modelId: string,
  before: FeatureFlag | undefined,
): Promise<FeatureFlag> {
  return owner.call("flags.set", {
    flag_id,
    model_id: modelId,
    value,
    default_value: before?.default_value ?? off,
    proven_benefit: before?.proven_benefit ?? false,
    ...(before?.evidence_run_id === undefined ? {} : { evidence_run_id: before.evidence_run_id }),
    ...(before === undefined ? {} : { expected: before.updated_at }),
  });
}
