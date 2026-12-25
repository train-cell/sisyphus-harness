/**
 * What a model gets (plan §7.2, §8.1). Deferral and Code Mode are settings of one model: they helped some models and made
 * another one slower. Each has a flag, off until its benefit is measured, and the profile of a model can only say no.
 */
import type { ContractTypes } from "@harness/protocol";
import type { FeatureFlag } from "@harness/runtime";
import { CODE, TOOL_SEARCH } from "./core/names.ts";
import { ToolError } from "./errors.ts";

export type ProfileSettings = ContractTypes["ProfileSettings"];

export const TOOL_FLAGS = {
  code_mode: {
    flag_id: "tools.code_mode",
    what: "Gives the model the tool `code`: a short script that calls the other tools",
  },
  deferral: {
    flag_id: "tools.deferral",
    what: "Shows only name and one line of the tools that are not direct, and loads them with `tool_search`",
  },
  shortlist: {
    flag_id: "tools.shortlist",
    what: "With `tools.deferral`: shows the few tools whose words fit the task at once, so that the model need not search for them",
  },
} as const;

export type ToolFlag = keyof typeof TOOL_FLAGS;

export interface ToolSettings {
  readonly codeMode: boolean;
  readonly deferral: boolean;
  /** The search of `tool_search` is asked once with the goal, and its first few are given before the first request. */
  readonly shortlist: boolean;
  /** Tools beside the six that the model gets at once. */
  readonly direct: readonly string[];
  /** Tools of the six that this model gets only when it asks for them. */
  readonly deferred: readonly string[];
  /** What the model reads of one result. `read` and `bash` choose what to show within it. */
  readonly outputBytes: number;
}

/** The plain baseline: four tools, and everything else in full. */
export const ALL_OFF: ToolSettings = {
  codeMode: false,
  deferral: false,
  shortlist: false,
  direct: [],
  deferred: [],
  outputBytes: 16_384,
};

/** The settings of one model from the stored flags and its profile. */
export function toolSettings(
  modelId: string,
  flags: readonly FeatureFlag[],
  profile?: ProfileSettings,
): ToolSettings {
  const isOn = (name: ToolFlag): boolean => {
    const { flag_id } = TOOL_FLAGS[name];
    const mine = flags.filter((row) => row.flag_id === flag_id);
    const row =
      mine.find((item) => item.model_id === modelId) ?? mine.find((item) => item.model_id === "*");
    if (row === undefined) return false;
    if (row.value.kind !== "switch") {
      throw new ToolError("ERR_FLAG_VALUE", `the flag ${flag_id} must be on or off`, "none");
    }
    return row.value.value;
  };
  return {
    codeMode: isOn("code_mode") && (profile?.code_mode ?? true),
    deferral: isOn("deferral"),
    shortlist: isOn("shortlist"),
    direct: profile?.direct_tools ?? [],
    deferred: (profile?.deferred_tools ?? []).filter(
      (name) => name !== TOOL_SEARCH && name !== CODE,
    ),
    outputBytes: profile?.output_limits.max_tool_output_bytes ?? ALL_OFF.outputBytes,
  };
}

/** The flags as rows of the contract type, for a surface that lists them and for the first start. */
export function defaultToolFlags(nowUtc: string): FeatureFlag[] {
  return Object.values(TOOL_FLAGS).map(({ flag_id }) => ({
    flag_id,
    model_id: "*",
    value: { kind: "switch", value: false },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: nowUtc,
  }));
}
