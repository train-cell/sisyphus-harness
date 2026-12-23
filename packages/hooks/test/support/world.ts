/** Hooks without a kernel: each one is a function, and a small table says who may do what. */
import type { HookManifest } from "../../src/events.ts";
import { type HookProblem, RunHooks, type RunHooksOptions } from "../../src/hooks.ts";
import { MemoryHookLog } from "../../src/log.ts";
import { fitsTool } from "../../src/pattern.ts";
import type { HookInput, Recheck, Right } from "../../src/rights.ts";
import type { HookEnd, HookRunner, HookStart } from "../../src/runner.ts";
import type { ActiveHook } from "../../src/set.ts";

/** What a hook does with its input: an answer, a text as it is, or a whole end. */
export type Act = (input: HookInput) => unknown;

export const manifestOf = (extra: Partial<HookManifest> & { hook_id: string }): HookManifest => ({
  event: "PreToolUse",
  priority: 100,
  security: true,
  timeout_ms: 2_000,
  command: ["node", "guard.mjs"],
  ...extra,
});

export const ended = (output: string, extra: Partial<HookEnd> = {}): HookEnd => ({
  end: "exited",
  code: 0,
  output,
  outputBytes: Buffer.byteLength(output),
  isRedacted: false,
  durationMs: 5,
  ...extra,
});

/** Runs the functions, and notes who was asked with what. */
export class TableRunner implements HookRunner {
  readonly asked: { readonly id: string; readonly input: HookInput }[] = [];
  readonly acts = new Map<string, Act>();

  async run({ words, input }: HookStart, signal: AbortSignal): Promise<HookEnd> {
    signal.throwIfAborted();
    const id = words[0] ?? "";
    const given = JSON.parse(input) as HookInput;
    this.asked.push({ id, input: given });
    const answer = await this.acts.get(id)?.(given);
    if (typeof answer === "string") return ended(answer);
    if (typeof answer === "object" && answer !== null && "end" in answer) return answer as HookEnd;
    return ended(JSON.stringify(answer));
  }
}

export type TestHook = Partial<HookManifest> & {
  readonly hook_id: string;
  readonly act?: Act;
  readonly problem?: string;
};

export interface TestHooks {
  readonly hooks: RunHooks;
  readonly runner: TableRunner;
  readonly log: MemoryHookLog;
  readonly problems: HookProblem[];
}

const order = (a: ActiveHook, b: ActiveHook) =>
  a.manifest.priority - b.manifest.priority || (a.manifest.hook_id < b.manifest.hook_id ? -1 : 1);

export function hooksOf(all: readonly TestHook[], extra: Partial<RunHooksOptions> = {}): TestHooks {
  const runner = new TableRunner();
  const log = new MemoryHookLog();
  const problems: HookProblem[] = [];
  const active = all.map(({ act, problem, ...rest }): ActiveHook => {
    if (act !== undefined) runner.acts.set(rest.hook_id, act);
    const manifest = manifestOf(rest);
    return problem === undefined
      ? { manifest, words: [rest.hook_id], problem: null }
      : { manifest, words: null, problem };
  });
  const set = {
    of: async (event: string, tool = "") =>
      active
        .filter(({ manifest }) => manifest.event === event)
        .filter(({ manifest }) => fitsTool(manifest.tool_pattern, tool))
        .sort(order),
  };
  const hooks = new RunHooks({
    set,
    runner,
    log,
    recheck: byPath,
    onProblem: (problem) => problems.push(problem),
    ...extra,
  });
  return { hooks, runner, log, problems };
}

const right = (verdict: Right["verdict"], reason: string, extra: Partial<Right> = {}): Right => ({
  verdict,
  reason,
  ring: null,
  answered_by: verdict === "ask" ? "review" : null,
  ...extra,
});

/** `src/` is free, `docs/` needs a question, `deploy/` a person, and everything else is refused. */
export const byPath: Recheck = {
  misfit: ({ arguments: values }) =>
    typeof (values as { path?: unknown }).path === "string" ? null : "path is missing",
  right: async ({ arguments: values }) => {
    const { path } = values as { path: string };
    if (path.startsWith("src/")) return right("allow", "it is in the scope");
    if (path.startsWith("docs/")) return right("ask", "docs need a question");
    if (path.startsWith("deploy/")) {
      return right("ask", "only a person", { answered_by: "person", ring: "ring_2b" });
    }
    return right("deny", "it is outside the scope");
  },
};

export const inputOf = (extra: Partial<HookInput> = {}): HookInput => ({
  event: "PreToolUse",
  session_id: "session-1",
  run_id: "run-1",
  project_id: "demo",
  tool_class: "edit",
  tool_name: "edit",
  arguments: { path: "src/σημείωση.md", text: "γειά" },
  ...extra,
});

export const never = new AbortController().signal;

export const allow = () => ({ action: "allow", reason: "εντάξει" });
export const deny = (reason = "όχι") => ({ action: "deny", reason });
export const ask = (reason = "ρώτα") => ({ action: "ask", reason });
export const modify = (changed_arguments: object, reason = "μικρότερο") => ({
  action: "modify",
  reason,
  changed_arguments,
});
