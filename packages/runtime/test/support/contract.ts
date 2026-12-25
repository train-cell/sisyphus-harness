/** The contract of a task in a test, and the time in which it runs. */
import type { Clock } from "../../src/clock.ts";
import type { TaskContract } from "../../src/loop/ports.ts";

/** A moment for tests in which no kernel takes part. */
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
        kind: "command",
        description: "Η σημείωση υπάρχει",
        target: "cat note.md",
        required: true,
      },
    ],
    mode: "accept_edits",
    editable_scope: ["."],
    tool_classes: ["read", "write", "shell"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    ...extra,
  };
}

/** stands in: the clock of the computer. Time stands still, except when a test or a wait moves it. No test waits, and none can be too slow. */
export class TestClock implements Clock {
  readonly slept: number[] = [];
  readonly #timers = new Map<number, { at: number; action: () => void }>();
  #now: number;
  #next = 0;

  constructor(start = START) {
    this.#now = start;
  }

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
