/**
 * The output filters of a run (plan §8.4), over the kernel. A kernel that does not have the method yet says so once, and then every
 * long output is cut in the middle, as without the feature.
 */
import { type ContextFlags, type FilterKernel, OutputFilters } from "@harness/context";
import { type KernelClient, KernelError, METHODS } from "@harness/protocol";
import type { KernelRunStore } from "@harness/runtime";

const METHOD = "tokenizer.compress_tool_output";

export interface FiltersOptions {
  readonly system: KernelClient;
  readonly runId: string;
  readonly store: Pick<KernelRunStore, "append">;
  readonly flags: ContextFlags;
  readonly note: (text: string) => void;
}

/** Null: the feature is off. */
export function outputFilters(options: FiltersOptions): OutputFilters | null {
  const { system, runId, store, flags, note } = options;
  if (!flags.isOn("output_filters")) return null;
  return new OutputFilters({
    kernel: kernelFilter(system),
    runId,
    flags,
    note,
    record: (payload) => store.append({ type: "status", payload }),
  });
}

function kernelFilter(system: KernelClient): FilterKernel {
  // The client checks every method against its table. This one is asked for by its name, because a table may be older than this file.
  const call = system.call.bind(system) as (method: string, params: object) => Promise<unknown>;
  return async (params) => {
    if (!Object.hasOwn(METHODS, METHOD))
      throw new KernelError({
        code: "ERR_UNKNOWN_METHOD",
        message: `there is no ${METHOD}`,
        outcome: "not_sent",
      });
    return call(METHOD, params);
  };
}
