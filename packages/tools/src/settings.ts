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
  long_commands: {
    flag_id: "tools.long_commands",
    what: "Lets a command that takes longer than its call waits go on in the background as a job, instead of ending it. What it prints and its errors stand together then",
  },
} as const;

export type ToolFlag = keyof typeof TOOL_FLAGS;

/**
 * What in the profile of a model has to say yes before a switch counts for it. A switch that is not here works whatever a profile says.
 * `toolSettings` goes by this list, and so does whoever tells the person which models a switch leaves out.
 */
export const ASKS_PROFILE: ReadonlyMap<string, "code_mode"> = new Map([
  [TOOL_FLAGS.code_mode.flag_id, "code_mode"],
]);

/** The tools of the harness itself beyond the six (plan §7.2 "Deferred tools"). Each one is there only when its flag is on. */
export const OWN_TOOL_FLAGS = {
  ask: {
    flag_id: "tools.ask",
    what: "Gives the model the tool `ask`: it asks you a question with choices and waits for your answer, at most three times in a run. Only a run that you can answer has it",
  },
  steps: {
    flag_id: "tools.steps",
    what: "Gives the model the tool `steps`: it keeps the list of the steps of a longer task, at most 20, and you see how far each one is",
  },
  recall: {
    flag_id: "tools.recall",
    what: "Gives the model the tool `recall`: it searches the notes of the project, and never a private one or one that waits for your yes",
  },
  past: {
    flag_id: "tools.past",
    what: "Gives the model the tool `past`: it searches earlier conversations about the project. What was said to a model on this computer goes to no other computer",
  },
  note: {
    flag_id: "tools.note",
    what: "Gives the model the tool `note`: it keeps a note for the project. A fact, a way to do something and a correction wait for your yes",
  },
  schedule: {
    flag_id: "tools.schedule",
    what: "Gives the model the tool `schedule`: it proposes a reminder or a job for later, and only your yes puts it into the calendar",
  },
  browser: {
    flag_id: "browser.enabled",
    what: "Gives the model the tool `browser` while you sit at the terminal: it opens web pages without a window, reads them and keeps pictures. You are asked about each host. A plan, a helper and a run in the background never have it",
  },
  web: {
    flag_id: "tools.web",
    what: "Gives the model the tool `web` while you sit at the terminal: it reads a web page as text, and searches with the service that you have written into `config/search.json`. You are asked about each host. A plan, a helper and a run in the background never have it",
  },
  helper: {
    flag_id: "tools.helper",
    what: "Gives the model the tool `helper`: another agent reads the project and answers one question. It changes nothing, and the run that asks pays for it, at most a quarter of what it has left",
  },
} as const;

export type OwnTool = keyof typeof OWN_TOOL_FLAGS;

export interface ToolSettings {
  readonly codeMode: boolean;
  readonly deferral: boolean;
  /** The search of `tool_search` is asked once with the goal, and its first few are given before the first request. */
  readonly shortlist: boolean;
  /** A command that takes longer than the call waits goes on as a job. */
  readonly longCommands: boolean;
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
  longCommands: false,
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
    const asked = ASKS_PROFILE.get(flag_id);
    return row.value.value && (asked === undefined || (profile?.[asked] ?? true));
  };
  return {
    codeMode: isOn("code_mode"),
    deferral: isOn("deferral"),
    shortlist: isOn("shortlist"),
    longCommands: isOn("long_commands"),
    direct: profile?.direct_tools ?? [],
    deferred: (profile?.deferred_tools ?? []).filter(
      (name) => name !== TOOL_SEARCH && name !== CODE,
    ),
    outputBytes: profile?.output_limits.max_tool_output_bytes ?? ALL_OFF.outputBytes,
  };
}
