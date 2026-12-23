/**
 * Results of reads that are still true (plan H6 "Reuse scoped read results"). A result is found again only for the same
 * project, the same state of the files, the same version of the tool, the same arguments, the same permissions and the same
 * model. Every change through this host empties the cache, and whoever knows of another change calls `clear`. The gate is
 * asked before each call by the runtime, so the cache holds no permission.
 */
import { canonicalSha256 } from "@harness/protocol";
import type { PlannedCall, ToolHost, ToolOutcome } from "@harness/runtime";
import type { ContextFlags } from "../flags.ts";

export interface ReadScope {
  /** Digest of the files that a read could see, for example of the commit and the changes. Null: nobody knows it. */
  readonly snapshot: string | null;
  /** Digest of the rules that hold now. */
  readonly policy: string;
  /** Model and template: another one reads the same bytes in another way. */
  readonly model: string;
  readonly toolVersion: string;
}

export interface ReadCacheOptions {
  readonly host: ToolHost;
  readonly flags: ContextFlags;
  /** Looks at the world. It is asked before every read. */
  readonly scope: (call: PlannedCall) => Promise<ReadScope>;
  /** Milliseconds now, and how long a result may be used. */
  readonly now: () => number;
  readonly maxAgeMs?: number;
}

export interface CachedHost extends ToolHost {
  clear(): void;
}

const MAX_AGE_MS = 10 * 60_000;
const MOST_RESULTS = 200;

export function withReadCache(options: ReadCacheOptions): CachedHost {
  const { host, flags, scope, now, maxAgeMs = MAX_AGE_MS } = options;
  const results = new Map<string, { readonly at: number; readonly outcome: ToolOutcome }>();
  /** Grows with every change, so that a read that ran beside a change is not kept. */
  let changes = 0;
  const clear = () => {
    changes += 1;
    results.clear();
  };
  const run = async (call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> => {
    if (!flags.isOn("read_cache")) return host.run(call, signal);
    if (call.tool.changes) {
      clear();
      // Emptied again afterwards: a read may have come in between.
      return host.run(call, signal).finally(clear);
    }
    // Counted before the look at the world: a change after it makes the look worthless.
    const before = changes;
    const found = await scope(call);
    if (found.snapshot === null) return host.run(call, signal);
    const key = canonicalSha256({
      ...found,
      project: call.contract.project,
      scope: call.contract.editable_scope,
      classes: call.contract.tool_classes,
      mode: call.contract.mode,
      tool: call.tool.name,
      values: call.values,
    });
    const kept = results.get(key);
    if (kept !== undefined && now() - kept.at < maxAgeMs) {
      flags.fired("read_cache");
      return kept.outcome;
    }
    const outcome = await host.run(call, signal);
    // A failure may be over the next time.
    if (outcome.ok && before === changes) {
      results.delete(key);
      results.set(key, { at: now(), outcome });
      const [oldest] = results.keys();
      if (results.size > MOST_RESULTS && oldest !== undefined) results.delete(oldest);
    }
    return outcome;
  };
  return {
    tools: host.tools,
    plan: (call, signal) => host.plan(call, signal),
    run,
    clear,
    ...(host.probe === undefined
      ? {}
      : { probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown") }),
  };
}
