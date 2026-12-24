/**
 * Feature flags as data (plan 5.4, H2 `feature-flag`). Every behavior of this package that a run can do without has one
 * entry here, and its default is off until a measured benefit is proven. With every flag off the runtime is the plain
 * single-worker baseline, `ours-all-off`.
 */
import type { ContractTypes } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";

export type FeatureFlag = ContractTypes["FeatureFlag"];
export type FlagValue = ContractTypes["FlagValue"];

export interface FlagDefinition {
  readonly flag_id: string;
  readonly what: string;
  readonly off: FlagValue;
  /** Null when the value may be used, else what is wrong with it. */
  readonly problem: (value: FlagValue) => string | null;
}

const onOff = (value: FlagValue) => (value.kind === "switch" ? null : "must be on or off");

export const RUNTIME_FLAGS = {
  check_repair: {
    flag_id: "runtime.check_repair",
    what: "How many times a failed acceptance check is given back to the model, instead of ending the run",
    off: { kind: "number", value: 0 },
    problem: (value) =>
      value.kind === "number" &&
      Number.isInteger(value.value) &&
      value.value >= 0 &&
      value.value <= 10
        ? null
        : "must be a whole number from 0 to 10",
  },
  input_check: {
    flag_id: "runtime.input_check",
    what: "Tells the model before its first request which files of the task are not there, and which names mean several",
    off: { kind: "switch", value: false },
    problem: onOff,
  },
  prompt_cache: {
    flag_id: "runtime.prompt_cache",
    what: "Asks the provider to keep the prefix of the conversation in its cache",
    off: { kind: "switch", value: false },
    problem: onOff,
  },
} as const satisfies Record<string, FlagDefinition>;

export type RuntimeFlag = keyof typeof RUNTIME_FLAGS;

/** The value for one model: its own row, else the row for every model, else the default, which is off. */
export class FlagSet {
  readonly #values = new Map<RuntimeFlag, FlagValue>();
  readonly #fired = new Map<string, number>();

  constructor(modelId: string, rows: readonly FeatureFlag[]) {
    for (const [name, definition] of entries()) {
      const mine = rows.filter((row) => row.flag_id === definition.flag_id);
      const row =
        mine.find((item) => item.model_id === modelId) ??
        mine.find((item) => item.model_id === "*");
      const value = row?.value ?? definition.off;
      const problem = definition.problem(value);
      if (problem !== null) {
        throw new RuntimeError("ERR_FLAG_VALUE", `the flag ${definition.flag_id} ${problem}`);
      }
      this.#values.set(name, value);
    }
  }

  /** `ours-all-off`: every flag at its off value, whatever is stored. */
  static allOff(): FlagSet {
    return new FlagSet("*", []);
  }

  /** For a run that a person has asked for something which needs this much. A higher value stays. */
  atLeast(name: RuntimeFlag, value: number): this {
    if (this.number(name) < value) this.#values.set(name, { kind: "number", value });
    return this;
  }

  isOn(name: RuntimeFlag): boolean {
    return this.#values.get(name)?.value === true;
  }

  number(name: RuntimeFlag): number {
    const value = this.#values.get(name)?.value;
    return typeof value === "number" ? value : 0;
  }

  /** Counts that a flag changed what the run did. A flag that never fires is dead weight. */
  fired(name: RuntimeFlag): void {
    const id = RUNTIME_FLAGS[name].flag_id;
    this.#fired.set(id, (this.#fired.get(id) ?? 0) + 1);
  }

  /** How often each flag changed something in this run. */
  uses(): Record<string, number> {
    return Object.fromEntries(this.#fired);
  }
}

/** The registry as rows of the contract type, for a surface that lists the flags and for the first start. */
export function defaultRows(nowUtc: string): FeatureFlag[] {
  return entries().map(([, definition]) => ({
    flag_id: definition.flag_id,
    model_id: "*",
    value: definition.off,
    default_value: definition.off,
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: nowUtc,
  }));
}

function entries(): [RuntimeFlag, FlagDefinition][] {
  return Object.entries(RUNTIME_FLAGS) as [RuntimeFlag, FlagDefinition][];
}
