/**
 * The tools of a run with short answers (plan 7.1 step 5, 8.4). It stands between the runtime and any tool host. A long
 * output is kept whole, and the model reads the lines that matter and the handle of the rest.
 */
import type { PlannedCall, ToolHost, ToolOutcome } from "@harness/runtime";
import type { ContextFlags } from "../flags.ts";
import { relevantLines } from "./lines.ts";
import type { EvidenceStore } from "./store.ts";

export interface EvidenceHostOptions {
  readonly host: ToolHost;
  readonly evidence: EvidenceStore;
  readonly flags: ContextFlags;
  /** What the model reads of one output, at most. */
  readonly maxBytes: number;
}

export function withEvidence(options: EvidenceHostOptions): ToolHost {
  const { host, evidence, flags, maxBytes } = options;
  // Without the flag the runtime cuts the middle out of a long output, and nothing of this file runs.
  if (!flags.isOn("evidence_lines")) return host;
  return {
    tools: host.tools,
    plan: (call, signal) => host.plan(call, signal),
    async run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
      const outcome = await host.run(call, signal);
      const whole = outcome.text.toWellFormed();
      const bytes = Buffer.byteLength(whole);
      if (bytes <= maxBytes) return outcome;
      const handles = await evidence.keep(call.contract.project.project_id, whole);
      flags.fired("evidence_lines");
      const [handle] = handles;
      const kept = handle === undefined ? {} : { handle };
      const facts = { outputBytes: bytes, ...kept, ...outcome.facts };
      return { ...outcome, text: shortText(whole, bytes, handles, maxBytes), facts };
    },
    ...(host.probe === undefined
      ? {}
      : { probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown") }),
  };
}

function shortText(
  whole: string,
  bytes: number,
  handles: readonly string[],
  maxBytes: number,
): string {
  const where = `All of it: ${handles.join(" ")}`;
  const lead = (shown: number, total: number) =>
    `[${shown} of ${total} lines, ${bytes} bytes in all. ${where}]`;
  const total = whole.split("\n").length;
  const room = maxBytes - Buffer.byteLength(lead(total, total)) - 1;
  const { text, shownLines, totalLines } = relevantLines(whole, Math.max(0, room));
  return `${lead(shownLines, totalLines)}\n${text}`;
}
