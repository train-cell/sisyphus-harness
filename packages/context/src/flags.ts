/**
 * The flags of this package (plan 5.4, 4 rule 6). Everything that a session can do without has one, and each is off until a
 * measured benefit is proven. With all of them off a session is the plain baseline: the context grows, the runtime cuts
 * the middle out of long outputs, and only a full window is made shorter, by the rules.
 */
import type { ContractTypes } from "@harness/protocol";
import { ContextError } from "./errors.ts";

export type FeatureFlag = ContractTypes["FeatureFlag"];

export const CONTEXT_FLAGS = {
  compaction: {
    flag_id: "context.compaction",
    what: "Compacts a session when the window fills up to the point of the policy",
  },
  background_compaction: {
    flag_id: "context.background_compaction",
    what: "Writes the summary of a compaction beside the conversation, so that nobody waits for it",
  },
  model_summary: {
    flag_id: "context.model_summary",
    what: "Lets the model that works write the summary of a compaction. What you said stays as you said it. It is one more request, paid from the budget of the run",
  },
  kept_summary: {
    flag_id: "context.kept_summary",
    what: "Lets the next task go on with the shortened conversation, instead of beginning with every message again",
  },
  evidence_lines: {
    flag_id: "context.evidence_lines",
    what: "Shows the lines of a long output that matter, instead of its beginning and its end",
  },
  output_filters: {
    flag_id: "context.output_filters",
    what: "Shortens test logs, builds, traces, diffs, JSON and logs by what they are, with the whole output behind a handle",
  },
  calibrated_counts: {
    flag_id: "tokenizer.calibrated",
    what: "Counts for a model without a tokenizer file with what its provider has counted before, instead of from the letters alone",
  },
  read_cache: {
    flag_id: "context.read_cache",
    what: "Gives the result of a read again while nothing has changed",
  },
  follow_up_rules: {
    flag_id: "context.follow_up_rules",
    what: "Asks or changes the project when a message says so, instead of always going on with the open task",
  },
  triggered_rules: {
    flag_id: "context.triggered_rules",
    what: "Stops an answer in which the words of a rule appear, adds the rule once and asks again",
  },
} as const satisfies Record<string, { readonly flag_id: string; readonly what: string }>;

export type ContextFlag = keyof typeof CONTEXT_FLAGS;

/** The value for one model: its own row, else the row for every model, else off. */
export class ContextFlags {
  readonly #on = new Set<ContextFlag>();
  readonly #fired = new Map<string, number>();

  constructor(modelId: string, rows: readonly FeatureFlag[]) {
    for (const name of Object.keys(CONTEXT_FLAGS) as ContextFlag[]) {
      const { flag_id } = CONTEXT_FLAGS[name];
      const mine = rows.filter((row) => row.flag_id === flag_id);
      const row =
        mine.find((item) => item.model_id === modelId) ??
        mine.find((item) => item.model_id === "*");
      if (row === undefined) continue;
      if (row.value.kind !== "switch") {
        throw new ContextError("ERR_FLAG_VALUE", `the flag ${flag_id} must be on or off`);
      }
      if (row.value.value) this.#on.add(name);
    }
  }

  static allOff(): ContextFlags {
    return new ContextFlags("*", []);
  }

  isOn(name: ContextFlag): boolean {
    return this.#on.has(name);
  }

  /** Counts that a flag changed something. A flag that never fires is dead weight. */
  fired(name: ContextFlag): void {
    const id = CONTEXT_FLAGS[name].flag_id;
    this.#fired.set(id, (this.#fired.get(id) ?? 0) + 1);
  }

  uses(): Record<string, number> {
    return Object.fromEntries(this.#fired);
  }
}
