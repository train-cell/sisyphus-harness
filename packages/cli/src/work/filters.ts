/**
 * The output filters of a run (plan §8.4), over the kernel. An older kernel, which does not have the method, says so once, and then
 * every long output is cut in the middle, as without the feature.
 */
import { type ContextFlags, OutputFilters } from "@harness/context";
import type { KernelClient } from "@harness/protocol";
import type { KernelRunStore } from "@harness/runtime";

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
    kernel: (params) => system.call("tokenizer.compress_tool_output", params),
    runId,
    flags,
    note,
    record: (payload) => store.append({ type: "status", payload }),
  });
}
