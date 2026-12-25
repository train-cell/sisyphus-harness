/** What a run used, for its record: the flags that changed something in it, and the parts of the harness (plan §4 rule 6, §10.7). */
import type { UsedInRun } from "@harness/protocol";

/** A part, and what it added to the prompt. */
export type SpentPart = UsedInRun["parts"][number];

/** The kernel takes no more names of one kind, and only IDs. What it does not take is left out: a run must be able to end. */
const MOST = 256;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

export function usedIn(given: {
  readonly modelId: string;
  readonly fired: Readonly<Record<string, number>>;
  readonly parts?: readonly SpentPart[];
  /** Everything that the run could have worked with. */
  readonly offered?: readonly string[];
}): UsedInRun {
  const parts = new Map((given.parts ?? []).map((part) => [part.part_id, part]));
  const idle = new Set((given.offered ?? []).filter((id) => !parts.has(id)));
  const flags = Object.entries(given.fired).map(([flag_id, times]) => ({ flag_id, times }));
  return {
    model_id: given.modelId,
    flags: flags.filter(({ flag_id, times }) => ID.test(flag_id) && times > 0).slice(0, MOST),
    parts: [...parts.values()].filter(({ part_id }) => ID.test(part_id)).slice(0, MOST),
    offered: [...idle].filter((id) => ID.test(id)).slice(0, MOST),
  };
}
