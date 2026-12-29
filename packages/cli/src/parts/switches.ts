/**
 * The switches that a measurement has found for one model (plan §4 rule 7, §10.2, D43). They are a part of the store like every other one: the
 * flag lab proposes them, the gate decides, and `undo` takes them back. The word of the person for this model comes first, then this, then the
 * row for every model, and without any of them a switch is off.
 */
import { CONTEXT_FLAGS } from "@harness/context";
import { type ContractTypes, parseStrict } from "@harness/protocol";
import { RECIPES_FLAG } from "@harness/router";
import { type Files, RUNTIME_FLAGS } from "@harness/runtime";
import { OWN_TOOL_FLAGS, TOOL_FLAGS } from "@harness/tools";
import { codeOf } from "../cause.ts";
import type { PartShelf, UsedPart } from "./in-use.ts";
import { shortName } from "./rules.ts";
import { SKILLS_FLAG } from "./skill.ts";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const SWITCHES_PREFIX = "flags.for-";
export const switchesId = (modelId: string): string => `${SWITCHES_PREFIX}${shortName(modelId)}`;
const FILE = "flags.json";

/** One needs what earlier runs have taught, and one a task that goes on with a conversation: a measurement runs each task alone. */
const NOT_IN_ONE_RUN: ReadonlySet<object> = new Set([
  CONTEXT_FLAGS.calibrated_counts,
  CONTEXT_FLAGS.kept_summary,
]);

/**
 * The switches about which a measurement may decide: they change how one run of one model works, and nothing beyond it. The reason for each
 * other one stands in `python/harness_evolve/flaglab/catalogue.py`, and a test compares the two lists with all flags of the program.
 */
export const MEASURED_FLAGS: ReadonlySet<string> = new Set(
  [
    RUNTIME_FLAGS.input_check,
    ...Object.values(CONTEXT_FLAGS).filter((flag) => !NOT_IN_ONE_RUN.has(flag)),
    ...Object.values(TOOL_FLAGS),
    // The one tool of its own that asks nobody and opens nothing of the person: a list in the record of the run.
    OWN_TOOL_FLAGS.steps,
    RECIPES_FLAG,
    SKILLS_FLAG,
  ].map(({ flag_id }) => flag_id),
);

export interface Switches {
  /** The exact name, because the ID of the part has only its digest. */
  readonly modelId: string;
  readonly isOn: ReadonlyMap<string, boolean>;
}

/** What the file says. Whoever has written something else gets an error and never a guess. */
export function switchesIn(files: Files): Switches {
  const wrong = () => Object.assign(new Error(`${FILE} has another form`), { code: "ERR_PART" });
  const told: unknown = parseStrict(files.get(FILE)?.toString("utf8") ?? "");
  if (!isObject(told) || !hasOnly(told, "model_id", "switches")) throw wrong();
  const { model_id: modelId, switches } = told;
  if (typeof modelId !== "string" || !Array.isArray(switches)) throw wrong();
  const isOn = new Map<string, boolean>();
  for (const one of switches as unknown[]) {
    if (!isObject(one) || !hasOnly(one, "flag_id", "is_on")) throw wrong();
    const { flag_id, is_on } = one;
    if (typeof flag_id !== "string" || typeof is_on !== "boolean" || isOn.has(flag_id))
      throw wrong();
    isOn.set(flag_id, is_on);
  }
  return { modelId, isOn };
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: object, ...names: readonly string[]): boolean =>
  Object.keys(value).sort().join() === names.join();

/** The stored rows, and one for each switch that was measured for this model and has no row of the person for it. */
export function withSwitches(
  rows: readonly FeatureFlag[],
  modelId: string,
  { isOn }: Pick<Switches, "isOn">,
): readonly FeatureFlag[] {
  const own = new Set(
    rows.filter(({ model_id }) => model_id === modelId).map(({ flag_id }) => flag_id),
  );
  const measured = [...isOn].filter(([id]) => MEASURED_FLAGS.has(id) && !own.has(id));
  return [...rows, ...measured.map(([flag_id, value]) => rowOf(flag_id, modelId, value))];
}

const rowOf = (flag_id: string, model_id: string, value: boolean): FeatureFlag => ({
  ...{ flag_id, model_id, times_fired_30d: 0, proven_benefit: value },
  value: { kind: "switch", value },
  default_value: { kind: "switch", value: false },
  updated_at: "1970-01-01T00:00:00.000Z",
});

/** One word for all switches that are on in a run. Two runs with other switches have another one. */
export function setOf(rows: readonly FeatureFlag[], modelId: string): string {
  const on = [...MEASURED_FLAGS].filter((id) => {
    const mine = rows.filter(({ flag_id }) => flag_id === id);
    const row =
      mine.find(({ model_id }) => model_id === modelId) ??
      mine.find(({ model_id }) => model_id === "*");
    return row?.value.kind === "switch" && row.value.value;
  });
  return on.length === 0
    ? "set.none"
    : `set.${on.length}.${shortName(on.sort().join()).slice(0, 8)}`;
}

export interface Measured {
  readonly rows: readonly FeatureFlag[];
  /** Null when nothing was measured for this model. */
  readonly used: UsedPart | null;
}

/** What was measured, for each model that has such a part, as it is live now. For the list of the person. */
export async function everyMeasured(
  shelf: PartShelf,
  note: (text: string) => void,
): Promise<readonly Switches[]> {
  const found: Switches[] = [];
  for (const id of shelf.ids.filter((name) => name.startsWith(SWITCHES_PREFIX)))
    try {
      const part = await shelf.read(id);
      if (part !== null && part.sha256 !== null) found.push(switchesIn(part.files));
    } catch (error) {
      note(`${id} cannot be read (${codeOf(error)}), so nothing of it counts`);
    }
  return found;
}

/** The rows that count in a run. A file that cannot be read changes nothing, and the person hears it. */
export async function measuredFor(given: {
  readonly shelf: Pick<PartShelf, "read">;
  readonly modelId: string;
  readonly rows: readonly FeatureFlag[];
  readonly note: (text: string) => void;
}): Promise<Measured> {
  const { shelf, modelId, rows, note } = given;
  const id = switchesId(modelId);
  try {
    const part = await shelf.read(id);
    if (part === null) return { rows, used: null };
    const { sha256, arm, files, is_edited } = part;
    const used: UsedPart = { id, sha256, arm, ...(is_edited === undefined ? {} : { is_edited }) };
    if (sha256 === null) return { rows, used };
    const found = switchesIn(files);
    if (found.modelId !== modelId)
      throw Object.assign(new Error("another model"), { code: "ERR_PART" });
    const others = [...found.isOn.keys()].filter((flag) => !MEASURED_FLAGS.has(flag));
    if (others.length > 0)
      note(`${id} says something about ${others.join(", ")}, and only you decide about that`);
    return { rows: withSwitches(rows, modelId, found), used };
  } catch (error) {
    note(`${id} cannot be read (${codeOf(error)}), so this task goes without it`);
    return { rows, used: null };
  }
}
