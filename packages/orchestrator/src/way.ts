/**
 * How a task is worked on (plan §8.3). One agent does most work. The other ways are used when the person asks for one, or when the row of a
 * flag for this very model says so. Parts are worked on by themselves only when the task lists them with their places: no model and no
 * guess about its words decides it.
 */
import type { ContractTypes } from "@harness/protocol";
import { OrchestratorError } from "./errors.ts";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const WAYS = ["single", "planned", "parallel", "scripted"] as const;
export type Way = (typeof WAYS)[number];

export interface WayFlag {
  readonly flag_id: string;
  readonly what: string;
}

export const ORCHESTRATION_FLAGS = {
  planned: {
    flag_id: "orchestration.planned",
    what: "A strong model plans and reviews, and another one does the work. For the models where a measurement shows a gain",
  },
  parallel: {
    flag_id: "orchestration.parallel",
    what: "Independent parts of a task are worked on at the same time, each in a copy of its own, when you ask for it or when the task lists them",
  },
  scripted: {
    flag_id: "orchestration.scripted",
    what: "A script of yours leads the agents and keeps what they have found, when you ask for it",
  },
  critic: {
    flag_id: "orchestration.critic",
    what: "Another agent reads a change that touches security, data, public interfaces or many files, or that no test covers",
  },
  external: {
    flag_id: "orchestration.external",
    what: "A program of somebody else that you have switched on with `external on` may do a part of a task, when you give it one",
  },
} as const satisfies Readonly<Record<string, WayFlag>>;

export interface WayChoice {
  readonly way: Way;
  /** `task`: the flag is on, and the task itself lists its parts. */
  readonly by: "person" | "task" | "flag" | "default";
  readonly why: string;
}

export interface WayWish {
  /** What the person has asked for, or null. */
  readonly asked: Way | null;
  readonly modelId: string;
  /** Every stored row of every flag. */
  readonly rows: readonly FeatureFlag[];
  /** False for a run that may change nothing. */
  readonly changes: boolean;
  /** How many independent parts the task lists, each with places of its own. */
  readonly listed: number;
}

/** `switchOn` is how a person switches a flag on, for the words of the refusal. */
export function chooseWay(wish: WayWish, switchOn: (flag: WayFlag) => string): WayChoice {
  const { asked, modelId, rows, changes, listed } = wish;
  if (asked !== null) {
    if (asked !== "single" && !isOn(ORCHESTRATION_FLAGS[asked], modelId, rows)) {
      const { flag_id } = ORCHESTRATION_FLAGS[asked];
      throw new OrchestratorError(
        "ERR_WAY_OFF",
        `${flag_id} is switched off. ${switchOn(ORCHESTRATION_FLAGS[asked])}`,
      );
    }
    return { way: asked, by: "person", why: "you have asked for it" };
  }
  if (changes && listed > 1 && isOn(ORCHESTRATION_FLAGS.parallel, modelId, rows)) {
    const { flag_id } = ORCHESTRATION_FLAGS.parallel;
    const why = `the task lists ${listed} parts with places of their own, and ${flag_id} is switched on for ${modelId}`;
    return { way: "parallel", by: "task", why };
  }
  if (changes && isOn(ORCHESTRATION_FLAGS.planned, modelId, rows)) {
    const { flag_id } = ORCHESTRATION_FLAGS.planned;
    return { way: "planned", by: "flag", why: `${flag_id} is switched on for ${modelId}` };
  }
  return { way: "single", by: "default", why: "one agent does it" };
}

/** The value for one model: its own row, else the row for every model, else off. */
export function isOn(
  { flag_id }: Pick<WayFlag, "flag_id">,
  modelId: string,
  rows: readonly FeatureFlag[],
): boolean {
  const mine = rows.filter((row) => row.flag_id === flag_id);
  const row =
    mine.find(({ model_id }) => model_id === modelId) ??
    mine.find(({ model_id }) => model_id === "*");
  return row?.value.kind === "switch" && row.value.value;
}
