/** What a run needs around it in a test: a contract, a small world with files, its tools, a gate and checks. */
import { canonicalSha256 } from "@harness/protocol";
import type { Clock } from "../../src/clock.ts";
import { RuntimeError } from "../../src/errors.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { EffectRef } from "../../src/kernel/run-store.ts";
import type {
  CheckRunner,
  PlannedCall,
  TaskContract,
  ToolCall,
  ToolGate,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
} from "../../src/loop/ports.ts";
import { type RunDeps, type RunResult, runTask } from "../../src/loop/run-task.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";

export const START = Date.parse("2026-03-02T10:00:00.000Z");

export function contractOf(extra: Partial<TaskContract> = {}): TaskContract {
  return {
    run_id: "run-1",
    session_id: "session-1",
    project: { project_id: "demo", root: "/Users/example/demo", display_name: "Δοκιμή" },
    base_revision: null,
    contract_revision: 1,
    goal: "Διόρθωσε τη σημείωση και τρέξε τα tests.",
    acceptance_checks: [
      {
        check_id: "note",
        kind: "file",
        description: "Η σημείωση υπάρχει",
        target: "note.md",
        required: true,
      },
    ],
    mode: "accept_edits",
    editable_scope: ["."],
    tool_classes: ["read", "edit", "test"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    ...extra,
  };
}

/** Time that stands still, except when a test or a wait moves it. No test waits, and none can be too slow. */
export class TestClock implements Clock {
  readonly slept: number[] = [];
  readonly #timers = new Map<number, { at: number; action: () => void }>();
  #now = START;
  #next = 0;

  now(): number {
    return this.#now;
  }

  async sleep(ms: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.slept.push(ms);
    this.pass(ms);
    signal.throwIfAborted();
  }

  after(ms: number, action: () => void): () => void {
    const id = this.#next++;
    this.#timers.set(id, { at: this.#now + ms, action });
    return () => this.#timers.delete(id);
  }

  /** Moves the time on and calls what is due. */
  pass(ms: number): void {
    this.#now += ms;
    const due = [...this.#timers].filter(([, timer]) => timer.at <= this.#now);
    for (const [id, { action }] of due.sort(([, a], [, b]) => a.at - b.at)) {
      this.#timers.delete(id);
      action();
    }
  }
}

const path = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
export const READ: ToolSpec = {
  name: "read",
  description: "Reads a file",
  parameters: { ...path, additionalProperties: false },
  toolClass: "read",
  changes: false,
};
export const EDIT: ToolSpec = {
  name: "edit",
  description: "Writes a file",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, text: { type: "string" } },
    required: ["path", "text"],
    additionalProperties: false,
  },
  toolClass: "edit",
  changes: true,
};

export type Act = (call: PlannedCall, signal: AbortSignal) => Promise<ToolOutcome> | ToolOutcome;

/** Files in memory with a tool that reads and one that writes. `log` has what happened, in order. */
export class World implements ToolHost {
  readonly tools: readonly ToolSpec[] = [READ, EDIT];
  readonly files = new Map<string, string>([["note.md", "παλιό κείμενο"]]);
  readonly log: string[] = [];
  /** How often each file was written: an effect that ran twice shows here. */
  readonly writes = new Map<string, number>();
  /** Replaces what a call does, by the name of the tool. */
  readonly acts = new Map<string, Act>();

  async plan(call: ToolCall): Promise<ToolPlan> {
    const target = String(call.values.path);
    return {
      summary: `${call.tool.name} ${target}`,
      effects: call.tool.changes
        ? [{ kind: "file_write", target, after_sha256: canonicalSha256(call.values.text ?? "") }]
        : [],
    };
  }

  async run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
    this.log.push(`${call.tool.name} ${call.values.path} begins`);
    const act = this.acts.get(call.tool.name);
    const outcome = await (act === undefined ? this.act(call) : act(call, signal));
    this.log.push(`${call.tool.name} ${call.values.path} ends`);
    return outcome;
  }

  act(call: PlannedCall): ToolOutcome {
    const name = String(call.values.path);
    if (call.tool.name === "edit") {
      this.files.set(name, String(call.values.text));
      this.writes.set(name, (this.writes.get(name) ?? 0) + 1);
      return { ok: true, text: `wrote ${name}` };
    }
    const text = this.files.get(name);
    if (text === undefined) throw new RuntimeError("ERR_FILE_MISSING", `there is no file ${name}`);
    return { ok: true, text };
  }

  async probe(effect: EffectRef): Promise<"applied" | "not_applied" | "unknown"> {
    const now = this.files.get(effect.target);
    const same = now !== undefined && canonicalSha256(now) === effect.expected_after_sha256;
    return same ? "applied" : "not_applied";
  }
}

/** Waits until a tool is told to stop, also when that was before it asked. */
export async function told(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
}

export const allowAll: ToolGate = { check: async () => ({ allow: true }) };

export const passes: CheckRunner = {
  run: async (check) => ({ check_id: check.check_id, outcome: "passed", detail: "εντάξει" }),
};

export interface Ran extends RunResult {
  readonly store: MemoryRunStore;
  readonly world: World;
  readonly clock: TestClock;
}

export interface TaskOptions
  extends Partial<Omit<RunDeps, "store" | "host" | "clock" | "provider">> {
  readonly contract?: Partial<TaskContract>;
  readonly store?: MemoryRunStore;
  readonly world?: World;
  readonly clock?: TestClock;
}

/** Runs a task in memory with everything allowed and every check passed, unless the test says otherwise. */
export async function run(provider: ProviderAdapter, options: TaskOptions = {}): Promise<Ran> {
  const { contract: extra, ...deps } = options;
  const clock = options.clock ?? new TestClock();
  const contract = contractOf(extra);
  const store = options.store ?? new MemoryRunStore(contract, () => clock.now());
  const world = options.world ?? new World();
  const result = await runTask(contract, {
    modelId: "replay-model",
    systemPrompt: "Είσαι βοηθός. Answer in the language of the user.",
    gate: allowAll,
    checks: passes,
    random: () => 0.5,
    projectExists: async () => true,
    ...deps,
    provider,
    clock,
    store,
    host: world,
  });
  return { ...result, store, world, clock };
}

/** The payloads of the events of one type or phase. */
export function payloads(store: MemoryRunStore, kind: string): Record<string, unknown>[] {
  return store.events
    .map((event) => ({ type: event.event_type, payload: event.payload as Record<string, unknown> }))
    .filter(({ type, payload }) => type === kind || payload.phase === kind)
    .map(({ payload }) => payload);
}

/** The events of a run as short lines, without the frames of text. */
export function lines(store: MemoryRunStore): string[] {
  return store.events
    .filter((event) => event.event_type !== "token_delta")
    .map((event) => {
      const { phase, tool, ok, state, code, terminal_state } = event.payload as Record<
        string,
        unknown
      >;
      const parts = [event.event_type, phase, tool, ok, code, state ?? terminal_state];
      return parts.filter((part) => part !== undefined).join(" ");
    });
}
